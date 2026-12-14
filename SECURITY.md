# Security policy

BusOps handles bookings, payments and passenger details, so security reports get priority.

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: open the **Security** tab of this repository and choose **Report a vulnerability**.

Include what you found, how to reproduce it, and what an attacker could do with it. You will get a reply within a few days. Once a fix is released, you are welcome to be credited in the release notes.

## Supported versions

Only the latest version on the `main` branch gets security fixes.

## Running BusOps safely

- Set a long random `JWT_SECRET` in production.
- Keep `server/.env` out of version control. It holds your MSG91 auth key, SMTP password and Razorpay secrets.
- Lock provider keys, such as the MSG91 auth key, to your server's IP address and give them only the permissions BusOps needs.
- Serve BusOps over HTTPS only.
