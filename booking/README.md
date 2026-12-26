# Turning on online booking

Use the Google account whose calendar you actually check.

1. Go to https://script.google.com and click **New project**. Name it "JolyShine booking".
2. Delete what's there, paste in everything from `Code.gs`, and save.
3. Pick **setupCheck** in the menu at the top and click **Run**. Google asks for permission to use your calendar and send email. It warns that the app is unverified because you wrote it yourself: click Advanced, then continue.
4. The log should list open times for the next Saturday.
5. Click **Deploy > New deployment > Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**. Click Deploy.
6. Copy the web app URL (it ends in `/exec`) into `BOOKING_API` near the top of the booking section in `js/main.js`.

## Deposits for one-time bookings

- One-time bookings pay a $15 deposit on Square. The time shows as "HOLD" on the calendar for 20 minutes, and becomes a booking once the deposit is paid.
- Add a time trigger for `checkDeposits` every 5 minutes (Apps Script > Triggers).
- After each detail, open the deposit link in the booking email or calendar event and press refund or keep.
- The amount, hold time and cancel window are in `CONFIG`. The website text also names them.

## Emails

`checkDeposits` also sends a reminder a day ahead, a refund-or-keep nudge to you an hour after each detail, and one review request (after you refund the deposit, or after a plan detail). Deleting the calendar event stops them.

## Day to day

- New bookings appear in your calendar and in your email.
- To block time off, add any event to the calendar. Events marked "Free" don't block.
- To cancel a booking, delete the event. To move it, drag it.
- After changing `Code.gs`, use **Deploy > Manage deployments > Edit > New version** so the URL stays the same.
