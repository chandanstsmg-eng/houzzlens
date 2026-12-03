# Deploying HouzzLens on the company server

About 20 minutes. You need: a Linux server (Ubuntu 22.04/24.04 is easiest) with a public IP, a domain or sub-domain for the site (for example `billing.yourcompany.com`), and SSH access.

> **Do not copy the `data/` folder from a development computer.** It holds the demo shop. The server starts with empty data, and real shops are created in the platform console.

## 1. Prepare the server (once)

```bash
# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && newgrp docker

# firewall: web traffic only (keep SSH open)
sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
```

At your domain provider, add an **A record**: `billing.yourcompany.com` → the server's public IP. Wait until `ping billing.yourcompany.com` shows that IP.

## 2. Put the code on the server

Either `git clone <your repository>` or copy the project folder **without** `node_modules`, `dist`, `data`, `galla-test` and any `.env`. Then:

```bash
cd houzzlens
cp .env.example .env
nano .env
```

Set at least:

```ini
DOMAIN=billing.yourcompany.com
PUBLIC_URL=https://billing.yourcompany.com
NODE_ENV=production
TRUST_PROXY=true
PLATFORM_ADMIN_EMAIL=you@yourcompany.com
PLATFORM_ADMIN_PASSWORD=<a strong password, 10+ characters>
# optional: ANTHROPIC_API_KEY=sk-ant-...   (reads supplier bill photos with AI)
```

## 3. Start it

```bash
docker compose up -d --build
docker compose logs -f app      # wait for "HouzzLens is running", then Ctrl+C
```

Caddy gets the HTTPS certificate by itself within a minute. Open `https://billing.yourcompany.com/platform`.

## 4. Secure the platform console (right away)

1. Sign in with `PLATFORM_ADMIN_EMAIL` / `PLATFORM_ADMIN_PASSWORD`.
2. **Account → Set up two-step sign-in** with Google Authenticator or Microsoft Authenticator.
3. Remove the `PLATFORM_ADMIN_PASSWORD=` line from `.env`, then `docker compose up -d`.
4. **Plans**: check the Standard/Pro prices and fill in the support phone and e-mail shops will see.

## 5. Create the shop: Srinidhi Vayuputra

Platform console → **Companies → New company**:

| Field | Value |
|---|---|
| Shop name | Srinidhi Vayuputra |
| Shop code | `srinidhi` (what the shop types once on each computer; cannot be changed later) |
| Plan | Pro (or Standard), with the agreed renewal date and price |
| Owner name | the owner's name |
| Owner PIN | 4 digits the owner chooses |
| Owner password | leave empty to generate one |
| Contact, GSTIN, city | as given by the shop |

Save, then use **Copy all** on the handover card and give it to the owner: the **shop link** (`https://billing.yourcompany.com/s/srinidhi`), the owner password and the PIN.

## 6. At the shop (each counter computer or tablet)

1. Open the shop link `https://billing.yourcompany.com/s/srinidhi`. It goes straight to the owner-password screen (no shop code to type).
2. Enter the owner password and a name for the counter (for example "Front counter"). This is the only time the password is needed on that computer.
3. The owner signs in with their PIN, then sets up:
   - **Shop details**: address, phone, GSTIN, bill prefix, bill footer, paper size.
   - **Staff**: one person per cashier, each with their own PIN.
   - **Products**: add them, or import a CSV/Excel. Use **Stock in** for opening stock.
   - **Suppliers**, if they want reorder lists and supplier WhatsApp orders.
4. Make one test bill and print it. If it is a GST shop, check the GST lines.

From then on, `https://billing.yourcompany.com` on that computer opens straight to the PIN screen. Owner and cashiers pick their name and type their PIN. Counters stay connected for about a year.

## 7. Backups

- Each shop is copied every night to the `rivetra-data` volume under `backups/<shop code>/`, and the last 30 days are kept.
- Copy them off the server regularly, for example once a week from your own computer:

  ```bash
  scp -r user@server:/var/lib/docker/volumes/houzzlens_rivetra-data/_data/backups ./houzzlens-backups
  ```

- The shop owner can also download their own backup any time from **Shop details → Download backup**.

## 8. Updating to a new version

```bash
cd houzzlens && git pull            # or copy the new files over
docker compose up -d --build
```

Data stays in the volume. Open screens show "A new version is ready, Reload now".

## 9. If something goes wrong

| Problem | What to do |
|---|---|
| Site not loading | `docker compose ps` and `docker compose logs --tail 100 app caddy`. Check that DNS points to the server and ports 80/443 are open. |
| "Choose your shop first" | The browser has no shop code yet. Enter `srinidhi`. |
| Shop forgot the owner password or PIN | Platform console → the company → Owner access → reset (shown once). |
| Locked out of the platform console | `docker compose exec app node dist/platform-admin.mjs reset-password you@yourcompany.com` (or `disable-totp`). |
| Restore a shop from a backup | Stop with `docker compose stop app`, copy the backup over the shop's file in `companies/`, delete its `-wal`/`-shm` files, then `docker compose start app`. |

## WhatsApp

- Works immediately: the **WhatsApp** button on a bill opens the customer's chat with a thank-you message and a link to the bill PDF. The cashier presses Send.
- To have bills (PDF attached), daily summaries and reminders go out by themselves, connect a WhatsApp Business number once in Platform → **Settings**. The steps are on that page and in README.md.
