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
  travelMinutes: 45,          // gap kept between jobs
  minNoticeHours: 12,         // no bookings sooner than this
  bookAheadDays: 90,
  maxPerPhone: 2,             // upcoming bookings allowed per phone number (a monthly plan counts as one)
  monthlyMinimum: 2,          // visits a monthly customer agrees to
  monthlyHold: 6,             // visits put on the calendar when a plan starts, including the minimum
  packages: {
    exterior: { name: 'Exterior Detail', price: 99, monthly: 69, minutes: 60 },
    interior: { name: 'Interior Detail', price: 119, monthly: 79, minutes: 75 },
    full: { name: 'Full Detail', price: 199, monthly: 129, minutes: 150 }
  },
  // Start times, and when each working block ends. Jobs must finish by the end.
  weekday: [{ end: '07:30', starts: ['05:30'] }, { end: '19:30', starts: ['17:00'] }],
  weekend: [{ end: '19:30', starts: ['09:00', '11:00', '13:00', '15:00', '17:00'] }],
  // School breaks: weekdays from the first to the last date (included) use the weekend times.
  breaks: [{ from: '2026-12-26', to: '2027-01-04' }]
};

function doGet(e) {
  try {
    var date = String((e && e.parameter && e.parameter.date) || '');
    if (!validDate_(date)) return json_({ ok: false, error: 'bad_date' });
    var pkgKey = String(e.parameter.pkg || ''), time = String(e.parameter.time || '');
    if (pkgKey) { // when would the second monthly visit be?
      if (!CONFIG.packages.hasOwnProperty(pkgKey) || !/^\d{2}:\d{2}$/.test(time)) return json_({ ok: false, error: 'invalid' });
      return json_({ ok: true, next: planVisits_(date, time, pkgKey, 2)[1] || null });
    }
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
    if (d.website) return json_({ ok: false, error: 'invalid' }); // hidden field only bots fill in
    var b = {
      id: clean_(d.requestId, 60), pkg: clean_(d.pkg, 20), date: clean_(d.date, 10), time: clean_(d.time, 5),
      name: clean_(d.name, 80), phone: clean_(d.phone, 30), email: clean_(d.email, 120),
      plan: d.plan === 'monthly' ? 'monthly' : 'once', next: clean_(d.next, 16),
      vehicle: clean_(d.vehicle, 100), address: clean_(d.address, 200), notes: clean_(d.notes, 1000)
    };
    var digits = b.phone.replace(/\D/g, '').slice(-10);
    if (b.plan === 'monthly' && d.agree !== true) return json_({ ok: false, error: 'invalid' });
    if (!CONFIG.packages.hasOwnProperty(b.pkg) || !validDate_(b.date) || !b.name || !b.address || digits.length !== 10) {
      return json_({ ok: false, error: 'invalid' });
    }

    // One booking at a time: the check and the save below can't overlap with another customer's.
    if (!lock.tryLock(20000)) return json_({ ok: false, error: 'server' });
    var cache = CacheService.getScriptCache();
    if (b.id && cache.get('req_' + b.id)) return json_({ ok: true }); // same request sent twice

    var cal = calendar_(), now = new Date();
    if (openSlots_(b.date, b.pkg, busyTimes_(b.date)).indexOf(b.time) < 0) return json_({ ok: false, error: 'taken' });
    var tag = 'Phone ID: ' + digits, bookings = {};
    cal.getEvents(now, new Date(now.getTime() + 300 * 864e5)).forEach(function (ev) {
      var text = String(ev.getDescription());
      if (text.indexOf(tag) >= 0) bookings[(text.match(/Booking ID: (\S+)/) || [])[1] || ev.getStartTime().getTime()] = 1;
    });
    if (Object.keys(bookings).length >= CONFIG.maxPerPhone) return json_({ ok: false, error: 'limit' });

    var pkg = CONFIG.packages[b.pkg], monthly = b.plan === 'monthly', visits = [{ date: b.date, time: b.time }];
    if (monthly) {
      visits = planVisits_(b.date, b.time, b.pkg, CONFIG.monthlyHold);
      // The customer agreed to the second date they saw, so stop if it has changed since.
      if (visits.length < CONFIG.monthlyMinimum || visits[1].date + ' ' + visits[1].time !== b.next) return json_({ ok: false, error: 'next' });
    }
    var ref = Utilities.getUuid().slice(0, 8), made = [], holds = {};
    try {
      visits.forEach(function (v, n) {
        var start = at_(v.date, v.time), end = new Date(start.getTime() + pkg.minutes * 6e4);
        var kind = monthly ? '$' + pkg.monthly + ' monthly, visit ' + (n + 1) : '$' + pkg.price;
        made.push(cal.createEvent('JolyShine: ' + pkg.name + ' (' + kind + ') - ' + b.name, start, end, {
          location: b.address,
          description: ['Phone: ' + b.phone, 'Email: ' + (b.email || '-'), 'Vehicle: ' + (b.vehicle || '-'), 'Notes: ' + (b.notes || '-'), '',
            monthly ? 'Monthly plan, ' + CONFIG.monthlyMinimum + '-month minimum agreed on ' + Utilities.formatDate(now, CONFIG.timeZone, 'MMM d, yyyy') +
              '. If they cancel later, delete the visits that are left.' : 'One-time detail',
            'Booked on jolyshine.com', 'Booking ID: ' + ref, tag].join('\n')
        }));
        (holds[v.date] = holds[v.date] || []).push([start.getTime(), end.getTime()]);
      });
    } catch (err) { // all or nothing
      made.forEach(function (ev) { try { ev.deleteEvent(); } catch (e2) { console.error(e2); } });
      throw err;
    }
    // Remember them briefly in case the calendar takes a moment to show new events.
    Object.keys(holds).forEach(function (day) {
      cache.put('hold_' + day, JSON.stringify(JSON.parse(cache.get('hold_' + day) || '[]').concat(holds[day])), 60);
    });
    if (b.id) cache.put('req_' + b.id, '1', 21600);
    lock.releaseLock();

    sendEmails_(b, pkg, visits);
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'server' });
  } finally {
    lock.releaseLock();
  }
}

/* The booking is already saved here, so an email problem must never turn it into an error. */
function sendEmails_(b, pkg, visits) {
  function when(v) { return Utilities.formatDate(at_(v.date, v.time), CONFIG.timeZone, "EEEE, MMMM d 'at' h:mm a"); }
  var monthly = b.plan === 'monthly', first = when(visits[0]);
  var what = pkg.name + (monthly ? ', monthly plan at $' + pkg.monthly + ' a visit' : ', $' + pkg.price);
  var dates = visits.slice(0, monthly ? CONFIG.monthlyMinimum : 1).map(when).join('\n');
  try {
    MailApp.sendEmail(CONFIG.notifyEmail || Session.getEffectiveUser().getEmail(), (monthly ? 'New MONTHLY customer: ' : 'New booking: ') + first,
      [what, dates, '', b.name, b.phone, b.email, b.address, b.vehicle, b.notes].filter(String).join('\n'));
  } catch (err) { console.error(err); }
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(b.email)) return;
  try {
    MailApp.sendEmail({ to: b.email, name: 'JolyShine', subject: monthly ? 'Your JolyShine monthly plan is booked' : 'Your JolyShine detail is booked', body:
      'You\'re booked!\n\n' + what + '\n' + dates + '\n\n' + (monthly ?
        'Your plan has a ' + CONFIG.monthlyMinimum + '-month minimum: the visits above. After that we keep coming once a month until you cancel, and you can cancel anytime. ' +
        'You pay after each visit. Nothing is charged automatically.\n\n' : 'You pay after the detail is done.\n\n') +
      'Please have a water spigot and a power outlet available.\n\nNeed to change or cancel? Call or text (945) 248-1256.\n\nJolyShine\nhttps://jolyshine.com' });
  } catch (err) { console.error(err); }
}

/* Monthly visits: same weekday and week of the month (such as the first Saturday) at the same time.
   If that isn't open, the closest open time within a week, keeping the same hour if possible. */
function planVisits_(date, time, key, count) {
  var visits = [{ date: date, time: time }], busy = busyRange_(date, shift_(date, 31 * count + 10));
  while (visits.length < count) {
    var last = visits[visits.length - 1], target = nextMonth_(last.date), found = null, backup = null;
    for (var i = 0; i <= 14 && !found; i++) {
      var day = shift_(target, i % 2 ? (i + 1) / 2 : -i / 2), open = openSlots_(day, key, busy, true);
      if (open.indexOf(last.time) >= 0) found = { date: day, time: last.time };
      else if (!backup && open.length) backup = { date: day, time: open[0] };
    }
    if (!found && !backup) break;
    visits.push(found || backup);
  }
  return visits;
}
function nextMonth_(date) {
  var d = new Date(date + 'T00:00:00Z'), week = Math.ceil(d.getUTCDate() / 7), dow = d.getUTCDay();
  var t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  t.setUTCDate(1 + (dow - t.getUTCDay() + 7) % 7 + (Math.min(week, 4) - 1) * 7);
  if (week === 5) { var later = new Date(t.getTime() + 7 * 864e5); if (later.getUTCMonth() === t.getUTCMonth()) t = later; } // last one of the month
  return t.toISOString().slice(0, 10);
}
function shift_(date, days) { return new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10); }

function openSlots_(date, key, busy, anyDate) {
  var minutes = CONFIG.packages[key].minutes, gap = CONFIG.travelMinutes * 6e4, now = Date.now();
  var p = date.split('-'), dow = new Date(Date.UTC(+p[0], p[1] - 1, +p[2])).getUTCDay(), out = [];
  var free = dow === 0 || dow === 6 || CONFIG.breaks.some(function (b) { return date >= b.from && date <= b.to; });
  (free ? CONFIG.weekend : CONFIG.weekday).forEach(function (block) {
    var close = at_(date, block.end).getTime();
    block.starts.forEach(function (t) {
      var s = at_(date, t).getTime(), f = s + minutes * 6e4;
      if (f > close || s < now + CONFIG.minNoticeHours * 36e5 || (!anyDate && s > now + CONFIG.bookAheadDays * 864e5)) return;
      if (busy.some(function (x) { return s < x[1] + gap && f + gap > x[0]; })) return;
      out.push(t);
    });
  });
  return out;
}

function busyTimes_(date) {
  return busyRange_(date, date).concat(JSON.parse(CacheService.getScriptCache().get('hold_' + date) || '[]'));
}
function busyRange_(first, last) {
  var gap = CONFIG.travelMinutes * 6e4;
  return calendar_().getEvents(new Date(at_(first, '00:00').getTime() - gap), new Date(at_(last, '23:59').getTime() + gap)).filter(function (ev) {
    if (String(ev.getTransparency()) === 'TRANSPARENT') return false; // marked "Free" in the calendar
    return String(ev.getMyStatus()) !== 'NO';                        // invitations you declined
  }).map(function (ev) {
    if (!ev.isAllDayEvent()) return [ev.getStartTime().getTime(), ev.getEndTime().getTime()];
    // Block the whole of each day, whatever time zone the script itself is set to.
    var from = ev.getAllDayStartDate(), to = ev.getAllDayEndDate();
    function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
    return [at_(iso(from), '00:00').getTime(), at_(iso(to), '00:00').getTime()];
  });
}

function calendar_() {
  var c = CONFIG.calendarId === 'primary' ? CalendarApp.getDefaultCalendar() : CalendarApp.getCalendarById(CONFIG.calendarId);
  if (!c) throw new Error('Calendar not found: ' + CONFIG.calendarId);
  return c;
}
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
