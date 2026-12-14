# Contributing to BusOps

Thanks for helping. Bug reports, fixes and new OTA connectors are all welcome.

## Set up

You need Node.js 24 or later.

```bash
npm install
cp server/.env.example server/.env
```

Fill in `server/.env` as the README describes, then:

```bash
npm run build
npm run seed
npm start
```

For hot reload, run `npm run dev` and `npm run dev:web`, then open http://localhost:5173.

Use the test operator (operator code `test`) for trying changes. Never test against a real operator's data.

## Before you send a change

```bash
npm run typecheck -w server
npm test
npm run build
```

All three must pass. The same checks run on every pull request.

- Keep each pull request to one change, and describe what it fixes and how you checked it.
- Add or update a test in `server/test` when you change server behaviour.
- Follow the style of the code around your change.
- Use made-up names in sample data, never real companies or people.

## Adding an OTA connector

Each OTA gets an adapter in `connectors` in `server/src/ota.ts`. The README section on OTAs explains how seat changes reach them.

## Reporting bugs

Open an issue with the steps to reproduce it, what you expected, and what happened. For security problems, follow [SECURITY.md](SECURITY.md) instead.
