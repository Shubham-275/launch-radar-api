# Launch Radar API

Backend API for Launch Radar that scrapes startup launches and funding data using Mino AI.

## Setup

### 1. Create GitHub Repository

1. Go to github.com and create a new repository called `launch-radar-api`
2. Upload these files to the repository

### 2. Deploy to Vercel

1. Go to [vercel.com](https://vercel.com)
2. Click "Add New" → "Project"
3. Import your `launch-radar-api` GitHub repository
4. Before deploying, add environment variable:
   - Name: `MINO_API_KEY`
   - Value: `your-mino-api-key-here`
5. Click "Deploy"

### 3. Get Your API URL

After deployment, Vercel will give you a URL like:
```
https://launch-radar-api.vercel.app
```

Your API endpoint will be:
```
https://launch-radar-api.vercel.app/api/scrape
```

## API Usage

### Scrape All Sources

```bash
curl -X POST https://your-deployment.vercel.app/api/scrape
```

### Scrape Specific Source

```bash
curl -X POST https://your-deployment.vercel.app/api/scrape \
  -H "Content-Type: application/json" \
  -d '{"source": "producthunt"}'
```

Available sources:
- `producthunt`
- `techcrunch`
- `hackernews`
- `betalist`
- `indiehackers`

## Connecting to Lovable Frontend

In your Lovable app, call the API like this:

```javascript
const response = await fetch('https://your-deployment.vercel.app/api/scrape', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' }
});
const data = await response.json();
console.log(data.results);
```
