import os
from google import genai
from dotenv import load_dotenv

load_dotenv()
load_dotenv("../.env")

api_key = os.getenv("GEMINI_API_KEY")
print(f"Using API Key: {api_key[:10]}...")

client = genai.Client(api_key=api_key)

print("\nAvailable Models:")
try:
    for m in client.models.list():
        print(f"- {m.name}")
except Exception as e:
    print(f"Error listing models: {e}")
