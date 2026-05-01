import os
import io
import json
from datetime import datetime, timedelta
from fastapi import FastAPI, File, UploadFile, HTTPException, Depends, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from sqlalchemy import func, extract
from sqlalchemy.orm import Session
from dotenv import load_dotenv
from google import genai
from google.genai import types
from PIL import Image
from database import SessionLocal, engine, Base, Bill, BillItem, User
import time
from google.genai.errors import ServerError
import re
from jose import JWTError, jwt
from passlib.context import CryptContext
from pydantic import BaseModel
from typing import List, Optional

# Load .env from backend dir and parent dir
load_dotenv()
load_dotenv("../.env")

app = FastAPI(title="BillToText API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

Base.metadata.create_all(bind=engine)

# Ensure uploads dir exists relative to this file
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

api_key = os.getenv("GEMINI_API_KEY")
client = genai.Client(api_key=api_key)

# Model Rotation List (ordered by preference)
AVAILABLE_MODELS = [
    "gemini-2.0-flash-lite",
    "gemini-2.0-flash",
    "gemini-flash-latest"
]

# Auth Config
SECRET_KEY = os.getenv("SECRET_KEY", "your-secret-key")
ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7 # 7 days

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login")

# ── MODELS ────────────────────────────────────────────────────────

class UserCreate(BaseModel):
    email: str
    password: str
    full_name: str

class UserResponse(BaseModel):
    id: int
    email: str
    full_name: str

    class Config:
        from_attributes = True

class Token(BaseModel):
    access_token: str
    token_type: str

# ── AUTH UTILS ────────────────────────────────────────────────────

def get_password_hash(password):
    return pwd_context.hash(password)

def verify_password(plain_password, hashed_password):
    return pwd_context.verify(plain_password, hashed_password)

def create_access_token(data: dict):
    to_encode = data.copy()
    expire = datetime.utcnow() + timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    to_encode.update({"exp": expire})
    encoded_jwt = jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)
    return encoded_jwt

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

async def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    credentials_exception = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        email: str = payload.get("sub")
        if email is None:
            raise credentials_exception
    except JWTError:
        raise credentials_exception
    user = db.query(User).filter(User.email == email).first()
    if user is None:
        raise credentials_exception
    return user


EXTRACTION_PROMPT = """Analyze this bill/receipt image and extract ALL information.
Return ONLY a raw JSON object — no markdown, no code fences, no extra text.

{
  "shop_name": "store name or null",
  "shop_address": "full address or null",
  "shop_phone": "phone number or null",
  "date": "YYYY-MM-DD or null",
  "time": "HH:MM or null",
  "items": [
    {"name": "item name", "quantity": 1, "unit_price": 0.00, "total_price": 0.00}
  ],
  "subtotal": 0.00,
  "tax": 0.00,
  "discount": 0.00,
  "total": 0.00,
  "currency": "INR",
  "payment_method": "cash/card/upi or null"
}

Rules: prices are numbers only, null for missing fields, extract ALL line items."""


# ── AUTH ENDPOINTS ──────────────────────────────────────────────────

@app.post("/api/auth/signup", response_model=UserResponse)
async def signup(user_in: UserCreate, db: Session = Depends(get_db)):
    db_user = db.query(User).filter(User.email == user_in.email).first()
    if db_user:
        raise HTTPException(status_code=400, detail="Email already registered")
    
    new_user = User(
        email=user_in.email,
        full_name=user_in.full_name,
        hashed_password=get_password_hash(user_in.password)
    )
    db.add(new_user)
    db.commit()
    db.refresh(new_user)
    return new_user

@app.post("/api/auth/login", response_model=Token)
async def login(form_data: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = db.query(User).filter(User.email == form_data.username).first()
    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )
    
    access_token = create_access_token(data={"sub": user.email})
    return {"access_token": access_token, "token_type": "bearer"}

@app.get("/api/auth/me", response_model=UserResponse)
async def get_me(current_user: User = Depends(get_current_user)):
    return current_user


# ── EXTRACT ────────────────────────────────────────────────────────

def generate_with_retry(client, model_id, contents, max_retries=2):
    for attempt in range(max_retries):
        try:
            return client.models.generate_content(
                model=model_id,
                contents=contents,
                config=types.GenerateContentConfig(temperature=0.1)
            )
        except ServerError as e:
            if e.status_code == 503:
                wait = 2 ** attempt  # exponential backoff
                print(f"503 error, retrying in {wait}s...")
                time.sleep(wait)
            else:
                raise e
    raise Exception("Max retries exceeded due to server overload")

def extract_json(text):
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if match:
        return json.loads(match.group())
    raise ValueError("No valid JSON found")


@app.post("/api/extract")
async def extract_bill(
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        contents = await file.read()
        image = Image.open(io.BytesIO(contents))
        image = image.convert("RGB")
        image.thumbnail((1024, 1024))

        # ── MODEL ROTATION LOOP ──────────────────────────────────────
        response = None
        last_error = None
        
        for model_id in AVAILABLE_MODELS:
            try:
                print(f"Attempting extraction with {model_id}...")
                response = generate_with_retry(
                    client,
                    model_id,
                    [EXTRACTION_PROMPT, image]
                )
                if response:
                    break # Success!
            except Exception as e:
                last_error = e
                print(f"Model {model_id} failed: {str(e)}. Trying next...")
                continue
        
        if not response:
            raise last_error or Exception("All models failed to respond")
        # ─────────────────────────────────────────────────────────────

        text = response.text.strip()

        # Strip markdown fences if present
        if "```" in text:
            parts = text.split("```")
            for p in parts:
                p = p.strip()
                if p.startswith("json"):
                    p = p[4:]
                if p.strip().startswith("{"):
                    text = p.strip()
                    break

        #data = json.loads(text.strip())
        data = extract_json(response.text)

        # Save thumbnail
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        safe_name = "".join(c for c in (file.filename or "bill") if c.isalnum() or c in "._-")
        filename = f"{timestamp}_{safe_name}"
        filepath = os.path.join(UPLOAD_DIR, filename)
        img_thumb = image.copy()
        img_thumb.thumbnail((500, 700))
        img_thumb.save(filepath)

        # Save to DB
        try:
            bill_date = None
            if data.get("date"):
                try:
                    bill_date = datetime.strptime(data["date"], "%Y-%m-%d")
                except Exception:
                    pass

            db_bill = Bill(
                user_id=current_user.id,
                image_path=f"/uploads/{filename}",
                shop_name=data.get("shop_name"),
                shop_address=data.get("shop_address"),
                shop_phone=data.get("shop_phone"),
                date=bill_date,
                time=data.get("time"),
                subtotal=float(data.get("subtotal") or 0),
                tax=float(data.get("tax") or 0),
                discount=float(data.get("discount") or 0),
                total=float(data.get("total") or 0),
                currency=data.get("currency") or "INR",
                payment_method=data.get("payment_method"),
                raw_text=response.text,
            )
            db.add(db_bill)
            db.commit()
            db.refresh(db_bill)

            for item in data.get("items", []):
                db.add(BillItem(
                    bill_id=db_bill.id,
                    name=item.get("name", "Unknown"),
                    quantity=float(item.get("quantity") or 1),
                    unit_price=float(item.get("unit_price") or 0),
                    total_price=float(item.get("total_price") or 0),
                ))
            db.commit()

            return {"success": True, "bill_id": db_bill.id, "data": data}
        except Exception as e:
            db.rollback()
            raise e

    except json.JSONDecodeError as e:
        print(f"JSON Error: {str(e)}")
        print(f"Raw response: {text}")
        raise HTTPException(status_code=422, detail=f"Could not parse AI response: {str(e)}")
    except ServerError as e:
        if e.status_code == 503:
            raise HTTPException(
                status_code=503,
                detail="AI model is busy. Try again in a few seconds."
            )
        raise HTTPException(status_code=500, detail=str(e))
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))



# ── LIST BILLS ─────────────────────────────────────────────────────
@app.get("/api/bills")
async def get_bills(
    month: int = None,
    year: int = None,
    shop: str = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        query = db.query(Bill).filter(Bill.user_id == current_user.id)
        if month:
            query = query.filter(extract("month", Bill.date) == month)
        if year:
            query = query.filter(extract("year", Bill.date) == year)
        if shop:
            query = query.filter(Bill.shop_name.ilike(f"%{shop}%"))

        bills = query.order_by(Bill.created_at.desc()).limit(200).all()
        result = []
        for b in bills:
            cnt = db.query(BillItem).filter(BillItem.bill_id == b.id).count()
            result.append({
                "id": b.id,
                "image_path": b.image_path,
                "shop_name": b.shop_name,
                "shop_address": b.shop_address,
                "date": b.date.strftime("%Y-%m-%d") if b.date else None,
                "total": b.total,
                "currency": b.currency,
                "payment_method": b.payment_method,
                "created_at": b.created_at.isoformat(),
                "items_count": cnt,
            })
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── SINGLE BILL ────────────────────────────────────────────────────
@app.get("/api/bills/{bill_id}")
async def get_bill(
    bill_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        b = db.query(Bill).filter(Bill.id == bill_id, Bill.user_id == current_user.id).first()
        if not b:
            raise HTTPException(status_code=404, detail="Bill not found")
        items = db.query(BillItem).filter(BillItem.bill_id == b.id).all()
        return {
            "id": b.id,
            "image_path": b.image_path,
            "shop_name": b.shop_name,
            "shop_address": b.shop_address,
            "shop_phone": b.shop_phone,
            "date": b.date.strftime("%Y-%m-%d") if b.date else None,
            "time": b.time,
            "subtotal": b.subtotal,
            "tax": b.tax,
            "discount": b.discount,
            "total": b.total,
            "currency": b.currency,
            "payment_method": b.payment_method,
            "created_at": b.created_at.isoformat(),
            "items": [{"name": i.name, "quantity": i.quantity,
                       "unit_price": i.unit_price, "total_price": i.total_price} for i in items],
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── DELETE BILL ────────────────────────────────────────────────────
@app.delete("/api/bills/{bill_id}")
async def delete_bill(
    bill_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        b = db.query(Bill).filter(Bill.id == bill_id, Bill.user_id == current_user.id).first()
        if not b:
            raise HTTPException(status_code=404, detail="Bill not found")
        if b.image_path:
            try:
                img_name = os.path.basename(b.image_path)
                full_path = os.path.join(UPLOAD_DIR, img_name)
                os.remove(full_path)
            except Exception:
                pass
        db.query(BillItem).filter(BillItem.bill_id == bill_id).delete()
        db.delete(b)
        db.commit()
        return {"success": True}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))


# ── ANALYTICS ──────────────────────────────────────────────────────
@app.get("/api/analytics/summary")
async def analytics_summary(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        now = datetime.now()
        base_query = db.query(Bill).filter(Bill.user_id == current_user.id)
        
        total_bills = base_query.count() or 0
        total_spent = float(db.query(func.sum(Bill.total)).filter(Bill.user_id == current_user.id).scalar() or 0)
        avg_bill = float(db.query(func.avg(Bill.total)).filter(Bill.user_id == current_user.id).scalar() or 0)

        this_month = float(db.query(func.sum(Bill.total)).filter(
            Bill.user_id == current_user.id,
            extract("month", Bill.date) == now.month,
            extract("year", Bill.date) == now.year,
        ).scalar() or 0)

        lm = now.month - 1 if now.month > 1 else 12
        ly = now.year if now.month > 1 else now.year - 1
        last_month = float(db.query(func.sum(Bill.total)).filter(
            Bill.user_id == current_user.id,
            extract("month", Bill.date) == lm,
            extract("year", Bill.date) == ly,
        ).scalar() or 0)

        change_pct = round(((this_month - last_month) / last_month) * 100, 1) if last_month > 0 else 0

        return {
            "total_bills": total_bills,
            "total_spent": total_spent,
            "avg_bill": avg_bill,
            "this_month": this_month,
            "last_month": last_month,
            "change_pct": change_pct,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/analytics/monthly")
async def analytics_monthly(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        rows = db.query(
            extract("year", Bill.date).label("year"),
            extract("month", Bill.date).label("month"),
            func.sum(Bill.total).label("total"),
            func.count(Bill.id).label("count"),
        ).filter(
            Bill.user_id == current_user.id,
            Bill.date.isnot(None)
        ).group_by("year", "month").order_by("year", "month").all()
        return [{"year": int(r.year), "month": int(r.month),
                 "total": float(r.total or 0), "count": int(r.count)} for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/analytics/shops")
async def analytics_shops(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    try:
        rows = db.query(
            Bill.shop_name,
            func.sum(Bill.total).label("total"),
            func.count(Bill.id).label("count"),
        ).filter(
            Bill.user_id == current_user.id,
            Bill.shop_name.isnot(None)
        ).group_by(Bill.shop_name).order_by(
            func.sum(Bill.total).desc()
        ).limit(8).all()
        return [{"shop": r.shop_name, "total": float(r.total or 0), "count": int(r.count)} for r in rows]
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# ── STATIC FILES ───────────────────────────────────────────────────
FRONTEND_DIR = os.path.abspath(os.path.join(BASE_DIR, "..", "frontend"))

app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
