/**
 * JolyShine booking backend (Google Apps Script web app).
 * Your Google Calendar is the schedule: anything marked busy there blocks the
 * time on the website, and every website booking is added to it.
 * To cancel a booking, delete its calendar event. The time opens up again.
 * Setup steps are in booking/README.md.
 */
var CONFIG = {
  calendarId: 'primary',      // or the ID of a separate "JolyShine" calendar
  notifyEmail: '',            // blank = the Google account that owns this script
  timeZone: 'America/Chicago',
  travelMinutes: 30,          // gap kept between jobs
  stepMinutes: 30,            // a start time is offered this often
  minNoticeHours: 12,         // no bookings sooner than this
  bookAheadDays: 90,
  maxPerPhone: 2,             // upcoming bookings allowed per phone number
  packages: {
    exterior: { name: 'Exterior Detail ($99)', minutes: 75 },
    interior: { name: 'Interior Detail ($119)', minutes: 90 },
    full: { name: 'Full Detail ($199)', minutes: 180 }
  },
  // First and last start time of each working block, and when the block ends. Jobs must finish by the end.
  weekday: [{ first: '05:30', last: '05:30', end: '07:30' }, { first: '17:00', last: '17:00', end: '20:00' }], // school days
  weekend: [{ first: '09:00', last: '17:00', end: '20:00' }],
  // School breaks: weekdays from the first to the last date (included) use the weekend times.
  breaks: [{ from: '2026-12-26', to: '2027-01-04' }]
};

function doGet(e) {
  try {
    var date = String((e && e.parameter && e.parameter.date) || '');
    if (!validDate_(date)) return json_({ ok: false, error: 'bad_date' });
    var busy = busyTimes_(date), slots = {};
    Object.keys(CONFIG.packages).forEach(function (key) { slots[key] = openSlots_(date, key, busy); });
    return json_({ ok: true, date: date, slots: slots });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server' });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse(e.postData.contents);
    if (d.plan === 'monthly') return json_({ ok: false, error: 'invalid' }); // prepaid plans aren't sold through this form
    if (d.website) return json_({ ok: false, error: 'invalid' }); // hidden field only bots fill in
    var b = {
      id: clean_(d.requestId, 60), pkg: clean_(d.pkg, 20), date: clean_(d.date, 10), time: clean_(d.time, 5),
      name: clean_(d.name, 80), phone: clean_(d.phone, 30), email: clean_(d.email, 120),
      vehicle: clean_(d.vehicle, 100), address: clean_(d.address, 200), notes: clean_(d.notes, 1000)
    };
    var digits = b.phone.replace(/\D/g, '').slice(-10);
    if (!CONFIG.packages.hasOwnProperty(b.pkg) || !validDate_(b.date) || !b.name || !b.address || digits.length !== 10) {
      return json_({ ok: false, error: 'invalid' });
    }

    // One booking at a time: the check and the save below can't overlap with another customer's.
    if (!lock.tryLock(20000)) return json_({ ok: false, error: 'server' });
    var cache = CacheService.getScriptCache();
    if (b.id && cache.get('req_' + b.id)) return json_({ ok: true }); // same request sent twice

    var cal = calendar_(), now = new Date();
    if (openSlots_(b.date, b.pkg, busyTimes_(b.date)).indexOf(b.time) < 0) return json_({ ok: false, error: 'taken' });
    var tag = 'Phone ID: ' + digits;
    var mine = cal.getEvents(now, new Date(now.getTime() + (CONFIG.bookAheadDays + 2) * 864e5)).filter(function (ev) {
      return String(ev.getDescription()).indexOf(tag) >= 0;
    });
    if (mine.length >= CONFIG.maxPerPhone) return json_({ ok: false, error: 'limit' });

    var pkg = CONFIG.packages[b.pkg], start = at_(b.date, b.time), end = new Date(start.getTime() + pkg.minutes * 6e4);
    cal.createEvent('JolyShine: ' + pkg.name + ' - ' + b.name, start, end, {
      location: b.address,
      description: ['Phone: ' + b.phone, 'Email: ' + (b.email || '-'), 'Vehicle: ' + (b.vehicle || '-'),
        'Notes: ' + (b.notes || '-'), '', 'Booked on jolyshine.com', tag].join('\n')
    });
    // Remember it briefly in case the calendar takes a moment to show the new event.
    var holds = JSON.parse(cache.get('hold_' + b.date) || '[]');
    holds.push([start.getTime(), end.getTime()]);
    cache.put('hold_' + b.date, JSON.stringify(holds), 60);
    if (b.id) cache.put('req_' + b.id, '1', 21600);
    lock.releaseLock();

    sendEmails_(b, pkg, start);
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server' });
  } finally {
    lock.releaseLock();
  }
}

/* The booking is already saved here, so an email problem must never turn it into an error. */
function sendEmails_(b, pkg, start) {
  var when = Utilities.formatDate(start, CONFIG.timeZone, "EEEE, MMMM d 'at' h:mm a");
  try {
    MailApp.sendEmail(CONFIG.notifyEmail || Session.getEffectiveUser().getEmail(), 'New booking: ' + when,
      [pkg.name, when, '', b.name, b.phone, b.email, b.address, b.vehicle, b.notes].filter(String).join('\n'));
  } catch (err) { console.error(err); }
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(b.email)) return;
  try {
    MailApp.sendEmail({ to: b.email, name: 'JolyShine', subject: 'Your JolyShine detail is booked', body:
      'You\'re booked!\n\n' + pkg.name + '\n' + when + '\n\n' +
      'Please have a water spigot and a power outlet available. You pay after the detail is done.\n\n' +
      'Need to change or cancel? Call or text (945) 248-1256.\n\nJolyShine\nhttps://jolyshine.com' });
  } catch (err) { console.error(err); }
}

function openSlots_(date, key, busy) {
  var minutes = CONFIG.packages[key].minutes, gap = CONFIG.travelMinutes * 6e4, now = Date.now();
  var p = date.split('-'), dow = new Date(Date.UTC(+p[0], p[1] - 1, +p[2])).getUTCDay(), out = [];
  var free = dow === 0 || dow === 6 || CONFIG.breaks.some(function (b) { return date >= b.from && date <= b.to; });
  (free ? CONFIG.weekend : CONFIG.weekday).forEach(function (block) {
    var close = at_(date, block.end).getTime(), last = mins_(block.last);
    for (var m = mins_(block.first); m <= last; m += CONFIG.stepMinutes) {
      var t = ('0' + Math.floor(m / 60)).slice(-2) + ':' + ('0' + m % 60).slice(-2);
      var s = at_(date, t).getTime(), f = s + minutes * 6e4;
      if (f > close || s < now + CONFIG.minNoticeHours * 36e5 || s > now + CONFIG.bookAheadDays * 864e5) continue;
      if (busy.some(function (x) { return s < x[1] + gap && f + gap > x[0]; })) continue;
      out.push(t);
    }
  });
  return out;
}

function busyTimes_(date) {
  var gap = CONFIG.travelMinutes * 6e4, from = at_(date, '00:00').getTime();
  var list = calendar_().getEvents(new Date(from - gap), new Date(from + 24 * 36e5 + gap)).filter(function (ev) {
    if (String(ev.getTransparency()) === 'TRANSPARENT') return false; // marked "Free" in the calendar
    return String(ev.getMyStatus()) !== 'NO';                        // invitations you declined
  }).map(function (ev) {
    return ev.isAllDayEvent() ? [from, from + 24 * 36e5] : [ev.getStartTime().getTime(), ev.getEndTime().getTime()];
  });
  return list.concat(JSON.parse(CacheService.getScriptCache().get('hold_' + date) || '[]'));
}

function calendar_() {
  var c = CONFIG.calendarId === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(CONFIG.calendarId);
  if (!c) throw new Error('Calendar not found: ' + CONFIG.calendarId);
  return c;
}
function mins_(t) { return +t.slice(0, 2) * 60 + +t.slice(3); }
function at_(date, time) { return Utilities.parseDate(date + ' ' + time, CONFIG.timeZone, 'yyyy-MM-dd HH:mm'); }
function validDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  var d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, max); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** Run this once from the editor. It asks for permission and shows the open times for the next Saturday. */
function setupCheck() {
  var d = new Date(Date.now() + 2 * 864e5);
  while (Utilities.formatDate(d, CONFIG.timeZone, 'EEE') !== 'Sat') d = new Date(d.getTime() + 864e5);
  var date = Utilities.formatDate(d, CONFIG.timeZone, 'yyyy-MM-dd');
  console.log('Calendar: ' + calendar_().getName() + '. Emails left today: ' + MailApp.getRemainingDailyQuota());
  console.log('Open exterior times on ' + date + ': ' + openSlots_(date, 'exterior', busyTimes_(date)).join(', '));
}
