# Turning on online booking

Use the Google account whose calendar you actually check.

1. Go to https://script.google.com and click **New project**. Name it "JolyShine booking".
2. Delete what's there, paste in everything from `Code.gs`, and save.
3. Pick **setupCheck** in the menu at the top and click **Run**. Google asks for permission to use your calendar and send email. It warns that the app is unverified because you wrote it yourself: click Advanced, then continue.
4. The log should list open times for the next Saturday.
5. Click **Deploy > New deployment > Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**. Click Deploy.
6. Copy the web app URL (it ends in `/exec`) into `BOOKING_API` near the top of the booking section in `js/main.js`.

## Day to day

- New bookings appear in your calendar and in your email.
- To block time off, add any event to the calendar. Events marked "Free" don't block.
- To cancel a booking, delete the event. To move it, drag it.
- After changing `Code.gs`, use **Deploy > Manage deployments > Edit > New version** so the URL stays the same.
