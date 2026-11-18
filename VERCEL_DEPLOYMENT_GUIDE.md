# MAXMARKET — Vercel Deployment Guide

Your project is now 100% configured for Vercel deployment with:
- **Serverless Python Backend**: `api/index.py` & `requirements.txt`
- **Routing & Static Serving**: `vercel.json`
- **Dynamic API Origin Configuration**: `js/config.js`
- **Ready Git Repository**: Initialized and committed on local `master/main`

---

## Method 1: Deploy with GitHub (Recommended & Easiest)

1. **Create a new repository on GitHub**:
   - Go to [github.com/new](https://github.com/new).
   - Name it `maxmarket` and click **Create repository** (do not add a README/license since the repo is already initialized).

2. **Push your code from this folder**:
   Open PowerShell in this folder and run:
   ```powershell
   cd C:\Users\Student\Music\MAXMARKET_FIREBASE_BOTH_AUTH\maxmarket_frontend
   git branch -M main
   git remote add origin https://github.com/YOUR_GITHUB_USERNAME/maxmarket.git
   git push -u origin main
   ```

3. **Deploy on Vercel**:
   - Open [vercel.com/new](https://vercel.com/new).
   - Click **Import** next to your `maxmarket` repository.
   - Leave the Framework Preset as **Other** (Vercel automatically detects `vercel.json` and `api/index.py`).
   - Click **Deploy**!

---

## Method 2: Deploy with Vercel CLI

If you have Node/npx installed, you can deploy directly from your terminal:
```powershell
cd C:\Users\Student\Music\MAXMARKET_FIREBASE_BOTH_AUTH\maxmarket_frontend
npx vercel
```
Follow the interactive prompts:
- *Set up and deploy?* **Y**
- *Which scope?* (Select your account)
- *Link to existing project?* **N**
- *What's your project's name?* **maxmarket**
- *In which directory is your code located?* **./**

When ready for production:
```powershell
npx vercel --prod
```

---

## ⚠️ Important Firebase Step for Production

To allow Google Sign-In from your live Vercel domain:
1. Open [Firebase Console](https://console.firebase.google.com/project/localmarket-auth/authentication/settings).
2. Go to **Authentication** > **Settings** > **Authorized Domains**.
3. Click **Add Domain** and enter your Vercel domain (e.g. `maxmarket.vercel.app`).
