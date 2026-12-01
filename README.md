# FinGuard AI: Autonomous SaaS Governance, GST ITC & FinOps Audit Engine

FinGuard AI is a comprehensive, AI-powered web application designed to manage, audit, and optimize Software-as-a-Service (SaaS) expenses. Built for both individuals and corporate organizations, it acts as an autonomous financial auditor that prevents financial leakage, detects tax losses, and automates renewal governance.

## Key Features
- Dual-Mode Engine: Seamlessly switch between Personal Mode (for individuals) and Organization Mode (for teams with departmental budget caps).
- FinOps & GST Audit: Automatically detects duplicate subscriptions, price hikes (>5%), idle seat waste, and calculates the 18% GST ITC loss for missing GSTINs.
- AI CFO Chatbot: A rule-based NLP engine that answers financial queries (e.g., "Highest cost", "GST loss") in real-time.
- OCR Bill Scanner: Extracts vendor name, amount, date, and GSTIN from uploaded JPG/PDF bills using OCR.space API.
- Bank Reconciler: Cross-matches uploaded bank CSV files with registered subscriptions to detect Shadow IT and Ghost charges.
- Autonomous Action Agent: Triggers automated email alerts (via Resend API) and AI voice calls (via OmniDimension) for upcoming renewals.
- Business Verification: Implements a Reverse Penny Drop mechanism using Cashfree UPI (Sandbox) to verify corporate accounts.
- Security & Audit Trail: Maintains an immutable log of every user action to prevent insider fraud.

## Tech Stack
- Frontend: HTML5, CSS3, Vanilla JavaScript, Chart.js
- Backend: Node.js, Express.js, Multer, Node-Cron
- Database: Supabase (PostgreSQL) with Row Level Security (RLS)
- Authentication: Supabase OAuth (Google & GitHub)
- APIs & Integrations: OCR.space, Resend, OmniDimension, Cashfree, Ngrok

## Directory Structure
```text
FinGuard-AI/
│
├── public/                     # Frontend Static Assets
│   ├── index.html              # Main UI layout
│   ├── style.css               # Responsive styling & themes
│   └── app.js                  # Frontend logic & API calls
│
├── server.js                   # Core Node.js/Express backend
├── assistant-routes.js         # AI CFO Chatbot & NLP logic
├── schema.sql                  # Supabase database schema & RLS
├── package.json                # Project dependencies
├── .env                        # Environment variables (Ignored in Git)
└── .gitignore                  # Files excluded from GitHub
```
## How to Run Locally

1. Clone the repository:
```text
   git clone https://github.com/YOUR_USERNAME/FinGuard-AI.git
   cd FinGuard-AI
```
2. Install dependencies:
```text
   npm install
```
3. Set up Environment Variables:
```text
   Create a .env file in the root directory and add the required keys (Supabase, Resend, OCR, etc.).
```
4. Set up Database:
```text
   Run the schema.sql script inside your Supabase SQL Editor to create the tables and RLS policies.
```
5. Start the server:
```text
   npm start
```
## Developers
- Amit Choudhary
- Anisha Baloda
B.Tech Final Year Project
