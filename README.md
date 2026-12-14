# BusOps

Open-source platform for bus operators. An operator sets up buses, routes, trips and fares once, then sells every seat from one live seat ledger: at the counter, through its own website, and through OTAs. A seat can never be sold twice.

| Counter | Dashboard |
| --- | --- |
| ![Counter screen with the seat chart](screenshots/counter.png) | ![Dashboard with today's trips](screenshots/dashboard.png) |
| **Passenger booking site** | **Team** |
| ![Passenger booking site with search results](screenshots/booking-site.png) | ![Team screen for managers, clerks and crew](screenshots/team.png) |

## Run it

```bash
npm install
cp server/.env.example server/.env
```

Fill in `server/.env`: your mobile number as `MASTER_PHONE`, plus the MSG91 widget or SMTP settings so login codes can be delivered. Then:

```bash
npm run build
npm run seed
npm start
```

`npm run seed` creates two things, and is safe to run again:

- **The BusOps team login** (operator code `platform`, your `MASTER_PHONE`). From the team console you can add operators and open any of them to work as their owner.
- **A test operator** (operator code `test`, owner `MASTER_PHONE`) with a sample bus, route, fares and two weeks of trips, plus a test OTA key printed once. Use it to try changes and OTA integrations without touching real operators.

The passenger booking site for the test operator is at http://localhost:3000/book/test (each operator gets `/book/<operator code>`). Online payments need Razorpay keys; use Razorpay's test mode keys while testing. Without them, the site asks passengers to book at the counter or through an agent.

For development with hot reload, run `npm run dev` and `npm run dev:web`, then open http://localhost:5173.

Run the tests with `npm test`.

## Configuration

| Variable | Purpose | Default |
| --- | --- | --- |
| `DATABASE_URL` | Postgres connection string. Without it the server uses embedded PGlite. | unset |
| `PGLITE_DIR` | PGlite data folder when `DATABASE_URL` is unset | `.data` |
| `JWT_SECRET` | Token signing secret, required in production | random per start |
| `MASTER_PHONE` | Mobile number for the BusOps team login and the test operator, used by `npm run seed` | unset |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Online payments. Without them, online booking is turned off. | unset |
| `MSG91_WIDGET_ID`, `MSG91_WIDGET_TOKEN`, `MSG91_AUTHKEY` | Login codes by SMS through the MSG91 OTP widget. The widget ID and token are sent to the browser; the auth key stays on the server. | unset |
| `SMTP_URL` | Login codes by email, for example `smtps://user:password@smtp.example.com:465` | unset |
| `MAIL_FROM` | Sender of login code emails | `BusOps <no-reply@localhost>` |
| `PORT`, `HOST` | Listen address | `3000`, `0.0.0.0` |

## Login codes

Staff and agents sign in with their operator code and mobile number, then type a 6-digit code that expires in 5 minutes. With the MSG91 widget set up, MSG91 texts the code and checks it in the browser, and the server confirms the result with MSG91 before signing the person in. The server also emails its own code when the user has an email address and `SMTP_URL` is set, and either code works. The server needs at least one of them to start. See `server/.env.example`.

Sending OTP texts in India needs DLT registration: register as a sender with a DLT operator, get a sender ID and an OTP template approved, then link them to the widget in MSG91. Set the widget's code length to 6 digits. Email works the same day with any SMTP service.

## Managing buses

Owners and managers open **Manage** to see every bus in a grid. Each bus keeps its own settings, in four steps:

1. **Seat layout.** Drag seats, sleepers, toilets and emergency exits (on either side, at the back or in the walkway) into place, and keep seats for ladies. An existing bus can be edited later. Upcoming trips switch to the new layout, but a seat booked on an upcoming trip must keep its number, place and type.
2. **Routes and stops.** Type each stop with the time it's reached after departure. A bus can run several routes. **Add return route** fills in the reverse journey with mirrored timings, and **Start from** copies a route from another bus. When the stops stay the same, the fares are copied too.
3. **Fares.** Set a fare per journey for each seat type the bus has, or fill them from fares per leg.
4. **Schedule.** Pick the departure time and days, then generate trips.

The same city and stop name typed on two buses is stored once, so customers searching between two cities see every bus.

## Team

The owner adds managers, counter clerks and crew under **Manage > Team**, changes their role, blocks them, and sets anyone's email for login codes, including their own.

## Agents

A travel agent can work with several operators. Agent accounts with the same phone number are linked: after sign-in the agent picks an operator from a grid of logos, books seats, and sees bookings across all linked operators in one list.

## How seats work

A trip is an ordered list of stops, and each pair of neighbouring stops is a leg. Each seat stores its booked legs as bits in one `bigint`. A journey from stop `i` to stop `j` covers bits `i` to `j-1`, so one seat can be sold to several passengers on legs that don't overlap.

Selling a seat takes two steps:

1. **Hold.** Lock the seat rows, check booked bits and live holds, then record a hold that expires in 10 minutes.
2. **Confirm.** Set the booked bits with `booked = booked | mask` only where `booked & mask = 0`. If fewer rows change than seats held, the confirm fails.

This final check is what guarantees no double sale, even when a hold expires mid-payment.

Seat rules checked on every channel:

- **Ladies seats** set in the bus layout only take women.
- **Next to a woman.** A man can't take a seat beside a woman on any leg they share. Two seats count as side by side when they're in the same row and deck with neighbouring columns, so the aisle splits pairs. Confirm locks the neighbouring seats too, so two counters can't race past the rule.
- **Blocks.** Owners and managers can block a seat for everyone or keep it for one channel (counter, website, agents, all OTAs, or one OTA such as `ota:redbus`). A kept seat can open to everyone a set number of hours before departure. Booked or held seats can't be blocked.
- **Boarding.** Crew and staff mark each seat as boarded. A boarded seat can't be cancelled until it is unmarked.

## Modules

| File | Responsibility |
| --- | --- |
| `server/src/ledger.ts` | Seat map, holds, confirmation, cancellation and refunds |
| `server/src/inventory.ts` | Buses and seat layouts, routes and their stops, fares, schedules, trip generation |
| `server/src/agents.ts` | Agent accounts, commission, linked operators and agent bookings |
| `server/src/staff.ts` | Managers, counter clerks and crew |
| `server/src/bookings.ts` | Counter endpoints, manifest, public website endpoints |
| `server/src/payments.ts` | Razorpay orders and signed webhooks |
| `server/src/ota.ts` | OTA connectors, availability sync, inbound OTA API |
| `server/src/auth.ts` | OTP login, roles |
| `server/src/reports.ts` | Daily collection with GST, occupancy |
| `web/src/Counter.tsx` | Counter screen |
| `web/src/Agent.tsx`, `web/src/setup/Agents.tsx` | Agent portal (book seats, my bookings) and owner agent management |
| `web/src/Passenger.tsx` | Passenger site: search, seats, details, payment, ticket, find ticket |
| `web/src/setup` | Manage: the bus grid and each bus's seat layout, routes, fares and schedule |

## API

Staff endpoints need `Authorization: Bearer <token>` from `POST /api/auth/verify`.

| Method | Path | Who |
| --- | --- | --- |
| POST | `/api/auth/otp`, `/api/auth/verify` | anyone |
| GET, POST | `/api/buses`, `/api/stops`, `/api/routes` | owner, manager (GET also clerk) |
| PUT | `/api/buses/:id` | owner, manager |
| PUT | `/api/routes/:id/fares` | owner, manager |
| POST | `/api/schedules`, `/api/schedules/:id/trips` | owner, manager |
| GET | `/api/trips?date=`, `/api/trips/:id/seats?from=&to=` | staff |
| POST, DELETE | `/api/holds`, `/api/holds/:id` | staff |
| POST | `/api/bookings`, `/api/bookings/:pnr/cancel` | staff |
| GET | `/api/trips/:id/manifest` | staff, crew |
| PUT, POST | `/api/trips/:id/blocks`, `/api/trips/:id/blocks/release` | owner, manager |
| POST | `/api/trips/:id/boarding` | staff, crew |
| GET | `/api/reports/collection?date=`, `/api/reports/occupancy?date=` | owner, manager |
| GET, POST | `/api/ota-channels` | owner |
| GET | `/public/:operator/stops`, `/public/:operator/search?from=&to=&date=` | passengers |
| GET, POST | `/public/:operator/trips/:id/seats`, `/public/:operator/holds`, `/public/:operator/payments` | passengers |
| GET | `/public/:operator/payments/:orderId` (status and PNR), `/public/:operator/bookings/:pnr?phone=` | passengers |
| GET, POST, PATCH | `/api/agents`, `/api/agents/:id` | owner, manager |
| GET, POST, PATCH | `/api/staff`, `/api/staff/:id` | owner |
| GET, POST | `/api/agent/me`, `/api/agent/bookings`, `/api/agent/bookings/:pnr/cancel` | agent |
| GET, POST | `/api/agent/operators`, `/api/agent/switch` | agent |
| POST | `/payments/webhook` | payment gateway |
| GET, POST, DELETE | `/ota/v1/stops`, `/ota/v1/trips`, `/ota/v1/trips/:id/seats`, `/ota/v1/holds`, `/ota/v1/holds/:id`, `/ota/v1/bookings`, `/ota/v1/bookings/:pnr`, `/ota/v1/bookings/:pnr/cancel/quote`, `/ota/v1/bookings/:pnr/cancel` | OTAs, with `x-api-key` |

## Connecting an OTA

Each OTA gets an adapter in `connectors` in `server/src/ota.ts` that implements `pushAvailability`. Every seat change writes a `sync_events` row, and a worker pushes a fresh trip snapshot to each active channel every 2 seconds. Snapshots are idempotent, so retries are safe. OTAs that call us instead use the `/ota/v1` endpoints with the API key returned when the channel is created:

1. Map stops with `GET /ota/v1/stops`, which lists each boarding and dropping point with its city.
2. Read trips for a date, then live seats and fares for a stretch of the route.
3. Hold seats at checkout. Release a hold early with `DELETE /ota/v1/holds/:id` when the customer leaves; otherwise it expires on its own.
4. Confirm the booking with the OTA's own reference.
5. Before cancelling, `POST /ota/v1/bookings/:pnr/cancel/quote` returns the refund the operator's cancellation policy gives right now, without cancelling. Then cancel the whole booking or chosen seats.

**Sandbox.** The test operator created by `npm run seed` is the sandbox: give an OTA its test key and let them run the full flow against sample trips. Real operators get their own keys once the OTA is certified.

## Agent commission

Each agent has a commission rate set by the owner or manager. An agent booking stores that rate in `bookings.commission_bp`, so later rate changes do not alter past bookings. Settling money with agents happens outside BusOps.

## Not built yet

These follow the build plan: crew mobile app, report screens, real OTA adapters once API access is granted, SMS and WhatsApp providers, dynamic pricing and Docker packaging.

Phase 2 adds cargo and parcel booking on the operator's buses, and fleet management: vehicles, maintenance, crew and tracking.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, follow [SECURITY.md](SECURITY.md).

## License

BusOps is licensed under the [GNU Affero General Public License v3.0](LICENSE). You can use, change and sell it. If you change it and let others use it, including as an online service, you must publish your changed code under the same license.

Copyright (C) 2026 The BusOps authors
