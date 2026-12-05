# Front Row

[![CI](https://github.com/CDevmina/frontrow/actions/workflows/ci.yml/badge.svg)](https://github.com/CDevmina/frontrow/actions/workflows/ci.yml) [![Build and deploy](https://github.com/CDevmina/frontrow/actions/workflows/deploy.yml/badge.svg)](https://github.com/CDevmina/frontrow/actions/workflows/deploy.yml)

A movie booking site where seat picks show up live for everyone looking at the same showtime.

**Live demo:** https://icy-ground-0b3348300.3.azurestaticapps.net

Log in with `demo@frontrow.demo` / `FrontRowDemo2026`, or press "Log in as demo user" on the login page. Payments run in demo mode, so no money changes hands. Demo data resets every night.

![Booking a ticket on Front Row](docs/frontrow-flow.gif)

## How it works

```mermaid
flowchart LR
    Browser["React app<br/>(Azure Static Web Apps)"]
    API["Express API<br/>OpenAPI 3.0 + Socket.io<br/>(Azure Container Apps)"]
    Mongo[("MongoDB Atlas<br/>movies, users, bookings")]
    Redis[("Upstash Redis<br/>seat locks, booking sessions")]

    Browser -- "REST + JWT" --> API
    Browser <-- "WebSocket: seat updates" --> API
    API --> Mongo
    API --> Redis
```

When you pick seats, the API holds them in Redis for 5 minutes and sends a Socket.io event to everyone else on that showtime, so those seats show as taken on their screens. The countdown doesn't restart when you change seats. Paying turns the hold into a booking in MongoDB. Leaving the page, or letting the timer run out, puts the seats back on sale.

### Limits

The site has a public demo account that many people share, so the limits below are counted per network address as well as per account. Without them one visitor could hold or book a whole showing. The numbers live in `backend/src/config/limits.js`.

| Limit | Default |
| --- | --- |
| Seats per hold and per booking | 6 |
| How long a hold lasts | 5 minutes (`SEAT_HOLD_SECONDS`) |
| Open holds at once | 2 per address, 2 per account (the demo account only has the address limit) |
| Seats of one showing on hold at once, across everyone | 30% (60 of 200) |
| Holding the same seat again | twice per address per 30 minutes |
| Booked seats per showing | 12 per address, 12 per account, and at most half the showing for the demo account |
| Unpaid bookings | stop blocking their seats when the hold runs out |
| Requests per address | login 10 per 15 min, sign-up 5 per hour, new holds 12 per 10 min, seat changes 90 per minute, bookings 6 per 10 min and 20 per day, payments 10 per 10 min |

Demo bookings are cleared every night when the deploy workflow re-seeds the data.

The API reads the caller's address from the last `X-Forwarded-For` entry, which the Azure Container Apps ingress adds. Set `TRUST_PROXY=0` if nothing sits in front of the API, or to the number of proxies if there are more.

## Run it locally

You need Docker.

```bash
git clone https://github.com/CDevmina/FrontRow.git && cd FrontRow
cp .env.example .env   # set JWT_SECRET and REDIS_PASSWORD
docker compose up --build
```

Then load the demo movies and account:

```bash
docker compose exec backend npm run seed
```

The site is at http://localhost and the API docs are at http://localhost:5001/docs.

## Stack

- Frontend: React 18, Vite, Tailwind CSS
- API: Node.js 20, Express, oas3-tools (OpenAPI 3.0), Socket.io, JWT with bcrypt
- Data: MongoDB, Redis
- Hosting: Azure Container Apps, Azure Static Web Apps, MongoDB Atlas, Upstash
- CI/CD: GitHub Actions builds the image, deploys on every push to `main` and re-seeds the demo nightly

## Image credits

The posters and backdrops in `frontend/public/img/movies` come from [TMDB](https://www.themoviedb.org) and belong to the films' studios. They're here to make the demo look like a real cinema. This product uses the TMDB website's images but is not endorsed or certified by TMDB.
