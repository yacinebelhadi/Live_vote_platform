# EventVote — live voting for events

Voters scan a QR code on the big screen, vote once from their phone during a time window, and the results (top 3 / top 5 / top X, with counts and %) are revealed when voting ends.

**Languages:** English, العربية (Arabic, full right-to-left layout) and Français. Each visitor gets their device's language automatically and can switch with the selector on every page. Add `&lang=ar`, `&lang=fr` or `&lang=en` to any link to force a language. The big screen shows "Scan to vote" in all three languages under the QR. To add or change a translation, edit `js/i18n.js`.

The whole site is static files, so it can be hosted **free on GitHub Pages**. The database is the free tier of **Supabase** (Postgres). There is nothing to build and no server to run.

| Page | Who uses it | What it does |
|---|---|---|
| `index.html?p=<slug>` | Attendees (phones) | Vote, see the countdown, see results after the end |
| `display.html?p=<slug>` | Projector / big screen | Big QR with the event logo in the middle, countdown, live vote counter, then an animated podium reveal |
| `admin.html` | Organizers | Create, edit, duplicate, reset, delete, start, close and extend polls. Statistics, CSV export, access codes, branding |

---

## 1. About "one vote per device by MAC address"

**A website cannot read a device's MAC address.** No browser exposes it, on any OS. Modern iPhones and Android phones also use a different random MAC for each Wi-Fi network, so even the venue router can't rely on it. Any service that says it does web voting "by MAC address" is wrong about this.

EventVote uses signals that **don't depend on the network at all**. Switching Wi-Fi, 4G/5G, a VPN or a random MAC address changes nothing for them:

| Layer | What it stops |
|---|---|
| **Device token** saved in 4 places at once (localStorage, cookie, IndexedDB, Cache Storage). If any one survives, it's restored to the others | Reloading, closing the browser, changing network, clearing only cookies |
| **Browser fingerprint**: canvas rendering, WebGL GPU model, audio stack, installed fonts, screen, CPU cores, memory, timezone, languages, math engine (Strict mode) | Clearing all site data, private/incognito mode, new network, VPN, MAC randomization |
| **One-time access codes**: optional, printable cards with a personal QR | Everything, including people with several phones. The only 100% method |
| **Proof-of-work**: each vote needs about 16k SHA-256 hashes, computed in the background while the voter reads the question | Scripts that flood the API with fake votes |
| **Bot detection** (`navigator.webdriver`) | Selenium, Puppeteer and Playwright bots |
| **Per-IP limits**: max votes per IP, max attempts per minute (optional) | Floods from one network |
| **Server-side enforcement**: every rule runs inside Postgres (`cast_vote`), with database locks and a unique constraint | Editing the JavaScript, replaying requests, race conditions (tested with 20 parallel requests: exactly 1 accepted) |
| **Server clock**: the time window is checked with the database's `now()` | Changing the phone's date/time |
| **RLS**: voters can't read or write any table, only call 3 public functions | Reading or deleting other people's votes with the public key |

Every blocked attempt is logged with its reason and shown in the dashboard.

**Limits:**
- In Strict mode, two people with the **exact same phone model, OS version, language and settings** can produce the same fingerprint, and the second one would be blocked. This is more likely with many identical iPhones in one room. If that matters, use **Standard + access codes**.
- One person with **two different devices** can vote twice unless you use access codes. No website can prevent that.

---

## 2. Setup (about 10 minutes)

### A. Create the free database (Supabase)
1. Create an account at <https://supabase.com> and click **New project**. The free plan is enough.
2. Open **SQL Editor → New query**, paste the whole content of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
3. In **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up". Only you should have an account.
4. In **Authentication → Users → Add user → Create new user**, enter your e-mail and a strong password and tick "Auto confirm".
5. Back in **SQL Editor**, make that user an admin:
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'you@example.com';
   ```
6. In **Project Settings → API**, copy the **Project URL** and the **anon public** key.

### B. Configure the site
Edit `js/config.js`:
```js
window.EV_CONFIG = {
  SUPABASE_URL: 'https://abcdefgh.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOi...',
};
```
The anon key is meant to be public. All protection is enforced in the database.

### C. Publish on GitHub Pages (free)
1. Create a GitHub repository and push this folder to the `main` branch.
2. Go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The included workflow (`.github/workflows/pages.yml`) deploys on every push.
4. Your site is at `https://<user>.github.io/<repo>/`, and the dashboard at `.../admin.html`.

To test locally first, run `npx serve .` or `python3 -m http.server` and open `http://localhost:8000/admin.html`.

---

## 3. Free hosting options

| Host (static files) | Free tier | Notes |
|---|---|---|
| **GitHub Pages** ⭐ | Unlimited public sites, 100 GB/month | Workflow included. Custom domain + HTTPS |
| **Cloudflare Pages** | Unlimited bandwidth & requests | Fastest worldwide, best for big crowds. Connect the repo; build command: none; output dir: `/` |
| **Netlify** | Free plan (credit-based) | Drag-and-drop the folder at app.netlify.com/drop |
| **Vercel** | 100 GB/month | Import the repo; framework: "Other" |
| **Firebase Hosting** | 10 GB/month | `firebase init hosting` then `firebase deploy` |
| **Render (Static Site)** | 100 GB/month | Connect the repo; publish dir `.` |

| Database / backend | Free tier |
|---|---|
| **Supabase** ⭐ (used here) | 500 MB Postgres, 50k monthly users, unlimited API requests. **A free project pauses after 7 days without activity**: open the dashboard or the site a day before your event |
| Alternatives (code changes needed) | Firebase Firestore, Appwrite Cloud, Neon + Cloudflare Workers, PocketBase on Fly.io |

> **Custom domain for Supabase?** The pages include a Content-Security-Policy that only allows `*.supabase.co`. If you use a custom API domain, add it to `connect-src` in the 3 HTML files.

---

## 4. Running an event

1. **Branding** tab: set the event name, organizer and brand colour, and upload the event manager's logo. The logo appears in the headers, on the big screen and in the middle of every QR code. Scan the preview to check the QR still reads.
2. **＋ New poll**: enter the question and options (or paste a list), single or multiple choice, **Top X** to show (3, 5, 10, any number, or All), who sees results, and the protection level.
3. Click **📺 Screen** and put that tab full-screen on the projector (press `F`).
4. Click **▶ Start now** and enter the duration in minutes. The timer runs on the server clock. You can also schedule a start and end in the editor.
5. During the vote you can use **+5 min** or **■ Close now**. Watch **📊 Results** for live statistics.
6. When time is up, the screen automatically shows the **podium reveal** (3rd → 2nd → 1st), and voters' phones show the top X with % and counts.
7. Afterwards: **⬇️ CSV** export, **🖨 Print**. From the **⋯** menu you can **Duplicate** a poll for the next round, **Reset votes** or **Delete**.

### Statistics in the dashboard
Total votes, time left / duration, peak votes per minute, a votes-per-minute chart, number of networks (IPs), unique fingerprints, device split (iOS / Android / Windows / macOS…), blocked attempts by reason, possible duplicates that got through, access-code turnout, and the full ranking with counts, % of voters and % of choices (for multiple choice).

### Results visibility
- **After voting ends** (default): the public sees only the top X, and only after the end.
- **Live**: the public sees the top X during voting.
- **Admins only**: nobody sees results until you show them. On the screen, results are shown only when the display tab is open in a browser where you are logged in as admin.

### Access codes (strongest protection)
Turn on "Require one-time access codes" in the poll, then open **⋯ → Access codes**, generate N codes and print the cards (each has its own QR with the code built in). Put one in each badge or ticket. Each code can be used for one vote only.

---

## 5. Security checklist

- [x] Row Level Security on every table; voters only call `get_poll_public`, `cast_vote` and `get_results`
- [x] Admin functions check `is_admin()` server-side
- [x] Raw IPs are never stored, only a salted SHA-256 per poll
- [x] Strict Content-Security-Policy (no inline scripts, no third-party scripts; libraries are bundled in `js/vendor`)
- [x] All user text is HTML-escaped; CSV export is protected against formula injection
- [ ] Turn off public sign-ups (step A.3)
- [ ] Use a long admin password; optionally enable MFA in Supabase Auth
- [ ] Optional: add Cloudflare Turnstile through a Supabase Edge Function for a CAPTCHA layer

## 6. Files

```
index.html          voter page
display.html        big-screen page
admin.html          dashboard
css/style.css
js/config.js        ← your Supabase URL + anon key
js/i18n.js          translations (EN / AR / FR), language detection, RTL
js/common.js        shared helpers, QR rendering, results renderer
js/device.js        device token, fingerprint, proof-of-work
js/vote.js | display.js | admin.js
js/vendor/          supabase-js 2.x, qrcode-generator (bundled, no CDN)
supabase/schema.sql database: tables, RLS, all voting rules
.github/workflows/pages.yml
```

## 7. Screenshots

| Big screen (live) | Big screen (results reveal) |
|---|---|
| ![](docs/5-display-live.png) | ![](docs/8-display-results.png) |

| Dashboard statistics | Phones: vote → thank you → results |
|---|---|
| ![](docs/6-stats.png) | ![](docs/phones.png) |
