# 🧾 BillToText

A premium, AI-powered bill scanner and expense tracker. Upload images of your bills, and let Gemini Vision AI extract everything from shop details to individual product prices.

## ✨ Features

- **User Accounts**: Secure Login and Signup system. Your data is private and only accessible to you.
- **Model Rotation (Self-Healing)**: Automatically switches between `Gemini 2.0 Flash`, `Flash-Lite`, and `1.5 Flash` if a model is busy or reaches its limit.
- **AI Extraction**: Uses Google Gemini's latest models for high-accuracy OCR and structured data extraction.
- **Persistent Storage**: All bills are saved securely in a local SQLite database, segregated by user.
- **Expense Analytics**: Visualize your monthly spending patterns and top shops with interactive charts.
- **History & Search**: Search through past bills by store name or date.
- **Export**: Copy extraction results as JSON or download as CSV.
- **Dark Glassmorphism UI**: A premium, modern interface with smooth animations and responsive design.

## 🚀 Getting Started (Windows)

1. **Environment Setup**: Ensure your `.env` file in the root directory contains your API key and a secret key for authentication:
   ```env
   GEMINI_API_KEY=your_gemini_api_key
   SECRET_KEY=any_random_long_string
   ```
2. **Launch**: Double-click `start.bat` in the root folder.
   - This will automatically set up a Python virtual environment, install dependencies, and start the server.
3. **Open**: Navigate to [http://localhost:8000](http://localhost:8000) in your browser.

## 🛠️ Tech Stack

- **Frontend**: HTML5, Vanilla CSS (Glassmorphism), Vanilla JavaScript, Chart.js.
- **Backend**: Python FastAPI, SQLAlchemy (SQLite), JWT Authentication (passlib/jose).
- **AI**: Google Generative AI SDK (Gemini 2.0/1.5).

## 📁 Project Structure

- `/backend`: FastAPI server, authentication logic, database models, and AI rotation logic.
- `/frontend`: Web interface assets (HTML, CSS, JS).
- `start.bat`: One-click startup script for Windows.
