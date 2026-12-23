/**
 * Pure helpers for the Family Income PWA. No DOM, no network.
 * Loaded by index.html as a classic script (window.FamilyLogic) and by Node tests.
 * Aliases must stay aligned with the Voice & Smart Assistant lists in index.html.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FamilyLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var BCL_SHIFT = 'BC Liquor \u2022 Daily Shift Hours';
  var BCL_BW = 'BC Liquor \u2022 Bi-Weekly Pay';
  var BCL_GENERIC = '__BCL_GENERIC__';
  // Per person. Neha is not the same number as Aditya. Anyone else uses BCL_OTHER_DEFAULT_RATE.
  var BCL_DEFAULT_RATES = { Aditya: 25, Neha: 24.5 };
  var BCL_OTHER_DEFAULT_RATE = 25;
  var BCL_PREVIOUS_DEFAULT_RATE = 26;

  function bclDefaultRate(member) {
    if (Object.prototype.hasOwnProperty.call(BCL_DEFAULT_RATES, member)) return BCL_DEFAULT_RATES[member];
    return BCL_OTHER_DEFAULT_RATE;
  }

  function isFactoryBclRate(member, value) {
    var v = Number(value);
    if (!(v > 0)) return false;
    if (v === BCL_PREVIOUS_DEFAULT_RATE) return true;
    // 25 was never Neha's default. A phone that saved 25 is still on a factory rate.
    if (member === 'Neha' && v === 25) return true;
    return v === bclDefaultRate(member);
  }

  /**
   * Settings migration. Changes default rates only — never entry amounts.
   * Version 1: Neha's saved default becomes 24.5 whatever it was. Aditya's becomes
   * 25 only when it is exactly 26. Any other person's saved default of exactly 26
   * becomes 25.
   * Version 2: a phone that already ran version 1 and later saved 25 or 26 for Neha
   * is put back to 24.5. Any other saved Neha value stays. Version >= 2 leaves a
   * later manual default alone.
   */
  function migrateBclDefaultRates(rates, version) {
    var src = (rates && typeof rates === 'object') ? rates : {};
    var next = {};
    Object.keys(src).forEach(function (k) { next[k] = src[k]; });
    var v = Number(version) || 0;
    if (v >= 2) return { rates: next, version: 2, changed: false };
    if (v < 1) {
      next.Neha = BCL_DEFAULT_RATES.Neha;
      if (!(Number(next.Aditya) > 0) || Number(next.Aditya) === BCL_PREVIOUS_DEFAULT_RATE) next.Aditya = BCL_DEFAULT_RATES.Aditya;
      Object.keys(next).forEach(function (name) {
        if (name === 'Neha' || name === 'Aditya') return;
        if (Number(next[name]) === BCL_PREVIOUS_DEFAULT_RATE) next[name] = BCL_OTHER_DEFAULT_RATE;
      });
    }
    if (Number(next.Neha) === 25 || Number(next.Neha) === BCL_PREVIOUS_DEFAULT_RATE || !(Number(next.Neha) > 0)) {
      next.Neha = BCL_DEFAULT_RATES.Neha;
    }
    return { rates: next, version: 2, changed: true };
  }

  var MEMBERS = [
    { name: 'Aditya', aliases: ['aditya', 'adithya', 'aaditya', 'aditiya', 'adi', 'ady'] },
    { name: 'Neha', aliases: ['neha', 'nehaa', 'neeha'] },
    { name: 'Namit', aliases: ['namit', 'nameet', 'namith'] },
    { name: 'Shanaya', aliases: ['shanaya', 'shanaaya', 'shanya'] },
    { name: 'S.K. Surendra Katyal', aliases: ['s.k. surendra katyal', 'surendra katyal', 'surendra', 's.k.', 's.k', 'sk', 'papaji', 'papa'] }
  ];

  var STREAMS = [
    { stream: BCL_BW, aliases: ['bc liquor bi-weekly pay', 'bc liquor biweekly', 'bcl bi-weekly', 'bcl biweekly', 'bi-weekly pay', 'biweekly pay', 'paycheque', 'paycheck'] },
    { stream: BCL_SHIFT, aliases: ['bc liquor daily shift hours', 'bc liquor daily shift', 'bc liquor shift', 'daily shift'] },
    { stream: BCL_GENERIC, aliases: ['bc liquor', 'bcl', 'liquor store', 'liquor'] },
    { stream: 'Uber', aliases: ['uber eats', 'uber', 'ubar', 'oober'] },
    { stream: 'Lyft', aliases: ['lyft', 'lift'] },
    { stream: 'Instacart', aliases: ['instacart', 'insta cart', 'insta'] },
    { stream: 'LED Lights Sales', aliases: ['led lights sales', 'led lights', 'led'] },
    { stream: 'Envision', aliases: ['envision', 'invision'] },
    { stream: 'Monthly Salary', aliases: ['monthly salary', 'salary', 'tankhwah'] },
    { stream: 'Weekly Income', aliases: ['weekly income'] },
    { stream: 'Child Care Benefit', aliases: ['child care benefit', 'child care', 'ccb'] },
    { stream: 'Monthly Income', aliases: ['monthly income', 'pension'] }
  ];

  var SOLE = {
    Uber: 'Aditya', Lyft: 'Aditya', Instacart: 'Aditya', 'LED Lights Sales': 'Aditya', Envision: 'Aditya',
    'Monthly Salary': 'Neha', 'Weekly Income': 'Namit', 'Child Care Benefit': 'Shanaya', 'Monthly Income': 'S.K. Surendra Katyal'
  };

  var EN_UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  var EN_TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  var WEEKDAYS = [
    ['sunday', 'ravivar'], ['monday', 'somvar'], ['tuesday', 'mangalvar'], ['wednesday', 'budhvar'],
    ['thursday', 'guruvar', 'veervar'], ['friday', 'shukravar'], ['saturday', 'shanivar']
  ];
  var WD_LOOKUP = {};
  WEEKDAYS.forEach(function (names, idx) { names.forEach(function (n) { WD_LOOKUP[n] = idx; }); });
  var WD_RE = Object.keys(WD_LOOKUP).sort(function (a, b) { return b.length - a.length; }).join('|');
  var MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  var MONTH_LOOKUP = {};
  MONTHS.forEach(function (name, idx) {
    MONTH_LOOKUP[name] = idx;
    MONTH_LOOKUP[name.slice(0, 3)] = idx;
  });
  var MONTH_RE = Object.keys(MONTH_LOOKUP).sort(function (a, b) { return b.length - a.length; }).join('|');

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function shiftISO(iso, days) {
    var t = Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) + days * 86400000;
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }

  function dow(iso) {
    return new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))).getUTCDay();
  }

  function normalize(raw) {
    var t = String(raw || '');
    [
      ['आदित्य', ' aditya '], ['नेहा', ' neha '], ['आज', ' aaj '], ['कल', ' kal '], ['परसों', ' parso '],
      ['हटा', ' hata '], ['मिटा', ' mita '], ['बदल', ' badal '], ['उबर', ' uber '], ['बीसी', ' bc '], ['लिकर', ' liquor ']
    ].forEach(function (pair) { t = t.split(pair[0]).join(pair[1]); });
    t = t.toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/'s\b/g, ' ')
      .replace(/[०-९]/g, function (ch) { return String('०१२३४५६७८९'.indexOf(ch)); })
      .replace(/(\d),(\d{3})/g, '$1$2')
      .replace(/\$\s+/g, '$')
      .replace(/[^a-z0-9.$]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    t = convertNumberWords(t);
    return ' ' + t + ' ';
  }

  function convertNumberWords(text) {
    var enWord = Object.keys(EN_UNITS).concat(Object.keys(EN_TENS)).join('|');
    var enRe = new RegExp('\\b(?:' + enWord + ')(?:(?:\\s+|-)(?:' + enWord + '))?\\b', 'g');
    return text.replace(enRe, function (phrase) {
      var words = phrase.split(/[\s-]+/);
      var total = 0;
      words.forEach(function (w) {
        if (EN_UNITS[w] != null) total += EN_UNITS[w];
        else if (EN_TENS[w] != null) total += EN_TENS[w];
      });
      return String(total);
    });
  }

  function findMentions(text, table, key) {
    var flat = [];
    table.forEach(function (row) {
      row.aliases.forEach(function (a) { flat.push({ alias: a, value: row[key] }); });
    });
    flat.sort(function (a, b) { return b.alias.length - a.alias.length; });
    var found = [];
    var isWord = function (ch) { return /[a-z0-9.]/.test(ch || ''); };
    flat.forEach(function (item) {
      var from = 0;
      while (true) {
        var idx = text.indexOf(item.alias, from);
        if (idx === -1) break;
        from = idx + 1;
        var before = text[idx - 1];
        var after = text[idx + item.alias.length];
        if (isWord(before)) continue;
        if (isWord(item.alias[item.alias.length - 1]) && isWord(after)) continue;
        var end = idx + item.alias.length;
        if (found.some(function (f) { return idx < f.end && end > f.start; })) continue;
        found.push({ start: idx, end: end, value: item.value, alias: item.alias });
      }
    });
    return found.sort(function (a, b) { return a.start - b.start; });
  }

  function commandKind(norm) {
    if (/\b(don t|dont|do not|mat)\s+(delete|remove|hata)/.test(norm)) return '';
    if (/\b(delete|remove|erase|hatao|hata do|hata de|mitao|mita do|nikaalo|nikaal do|nikal do)\b/.test(norm)) return 'delete';
    if (/\b(change|update|correct|badal do|badlo|badal|replace)\b/.test(norm)) return 'update';
    if (/\b(set|make)\b/.test(norm) && /\bto\b/.test(norm)) return 'update';
    if (/\bko\b/.test(norm) && /\b(kar do|kardo)\b/.test(norm) && /\d/.test(norm)) return 'update';
    return '';
  }

  function extractDate(text, todayISO) {
    var y = Number(todayISO.slice(0, 4));
    var m = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
    if (m) {
      var iso = ymd(Number(m[1]), Number(m[2]), Number(m[3]));
      if (iso) return iso;
    }
    var md = text.match(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(' + MONTH_RE + ')\\b'));
    if (md) return yearGuess(MONTH_LOOKUP[md[2]], Number(md[1]), y, todayISO);
    var dm = text.match(new RegExp('\\b(' + MONTH_RE + ')\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b'));
    if (dm) return yearGuess(MONTH_LOOKUP[dm[1]], Number(dm[2]), y, todayISO);
    if (/\b(parso|parson|day before yesterday)\b/.test(text)) return shiftISO(todayISO, -2);
    if (/\b(yesterday|kal|kaal)\b/.test(text)) return shiftISO(todayISO, -1);
    if (/\b(today|aaj|tonight)\b/.test(text)) return todayISO;
    var wd = text.match(new RegExp('\\b(last\\s+)?(' + WD_RE + ')\\b'));
    if (wd) {
      var target = WD_LOOKUP[wd[2]];
      var diff = (dow(todayISO) - target + 7) % 7;
      if (diff === 0 && wd[1]) diff = 7;
      return shiftISO(todayISO, -diff);
    }
    return '';
  }

  function ymd(year, month, day) {
    var dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return '';
    return year + '-' + ('0' + month).slice(-2) + '-' + ('0' + day).slice(-2);
  }

  function yearGuess(monthIdx, day, year, todayISO) {
    var iso = ymd(year, monthIdx + 1, day);
    if (iso && iso > todayISO) iso = ymd(year - 1, monthIdx + 1, day);
    return iso || '';
  }

  function expandStreams(rawList) {
    var out = [];
    rawList.forEach(function (s) {
      if (s === BCL_GENERIC) {
        if (out.indexOf(BCL_SHIFT) === -1) out.push(BCL_SHIFT);
        if (out.indexOf(BCL_BW) === -1) out.push(BCL_BW);
      } else if (out.indexOf(s) === -1) out.push(s);
    });
    if (rawList.indexOf(BCL_GENERIC) !== -1 && (rawList.indexOf(BCL_SHIFT) !== -1 || rawList.indexOf(BCL_BW) !== -1)) {
      return rawList.filter(function (s) { return s !== BCL_GENERIC; });
    }
    return out;
  }

  function activeEntries(entries) {
    return Object.keys(entries || {}).map(function (k) { return entries[k]; }).filter(function (e) {
      if (!e || e.deleted === true || e.logged === false) return false;
      return (Number(e.amount) || 0) > 0 || (Number(e.hours) || 0) > 0;
    });
  }

  function extractTarget(norm) {
    var hours = norm.match(/\b(?:to|ko|as)\s+(\d+(?:\.\d+)?)\s*(?:hours|hrs|hr|ghante|ghanta|h)\b/);
    if (hours) return { kind: 'hours', value: Number(hours[1]) };
    var dollars = norm.match(/\b(?:to|ko|as)\s+\$?(\d+(?:\.\d+)?)(?:\s*(?:dollars|dollar|bucks))?\b/);
    if (dollars) return { kind: 'dollars', value: Number(dollars[1]) };
    var buck = norm.match(/\$(\d+(?:\.\d+)?)/);
    if (buck) return { kind: 'dollars', value: Number(buck[1]) };
    return null;
  }

  /**
   * Parse a delete or change command. Returns null when the text is not an edit
   * (so the existing log / question parsers keep handling it). Never writes state.
   * ctx: { todayISO, selectedISO, entries, rates }
   */
  function parseMutation(raw, ctx) {
    ctx = ctx || {};
    var today = ctx.todayISO;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today || '')) return null;
    var norm = normalize(raw);
    var kind = commandKind(norm);
    if (!kind) return null;
    var result = { kind: 'mutate', mutate: kind, text: String(raw || ''), items: [], errors: [], notes: [] };
    var saidDate = extractDate(norm, today);
    var dateISO = saidDate || ctx.selectedISO || today;
    if (!saidDate) result.notes.push('No date was said — using ' + dateISO + ' (the open day).');

    var memberMentions = findMentions(norm, MEMBERS, 'name');
    var members = [];
    memberMentions.forEach(function (m) { if (members.indexOf(m.value) === -1) members.push(m.value); });
    var streamMentions = findMentions(norm, STREAMS, 'stream').map(function (s) { return s.value; });
    var streams = expandStreams(streamMentions);

    if (!members.length && streams.length === 1 && SOLE[streams[0]]) members = [SOLE[streams[0]]];
    if (!members.length && streams.length > 1) {
      var soles = streams.map(function (s) { return SOLE[s] || ''; }).filter(Boolean);
      if (soles.length && soles.every(function (n) { return n === soles[0]; })) members = [soles[0]];
    }
    if (!members.length) {
      result.errors.push('Say who — Aditya, Neha, Namit, Shanaya, or S.K. (Surendra) Katyal.');
      return result;
    }

    var pool = activeEntries(ctx.entries);
    if (kind === 'delete') {
      members.forEach(function (member) {
        var hits = pool.filter(function (e) {
          if (e.member !== member || e.date !== dateISO) return false;
          if (!streams.length) return true;
          return streams.indexOf(e.stream) !== -1;
        });
        if (!hits.length) {
          result.errors.push('No saved ' + member + (streams.length ? ' • ' + streams.join(' / ') : '') + ' entry on ' + dateISO + ' to delete.');
          return;
        }
        hits.forEach(function (e) {
          result.items.push({
            op: 'delete',
            date: e.date,
            dateLabel: saidDate ? 'the date you said' : 'the open day',
            member: e.member,
            stream: e.stream,
            isHourly: Boolean(e.isHourly),
            previous: { amount: Number(e.amount) || 0, hours: e.hours, rate: e.rate },
            amount: 0,
            mode: 'replace'
          });
        });
      });
      return result;
    }

    var target = extractTarget(norm);
    if (!target) {
      result.errors.push('Say the new amount, for example “change Aditya Uber to 80”.');
      return result;
    }
    if (streams.length !== 1 && !(streams.length === 2 && streams.indexOf(BCL_SHIFT) !== -1 && target.kind === 'hours')) {
      if (target.kind === 'hours' && streams.indexOf(BCL_SHIFT) !== -1) streams = [BCL_SHIFT];
      else if (streams.length !== 1) {
        result.errors.push('Say which job to change (Uber, Lyft, BC Liquor, …).');
        return result;
      }
    }
    if (target.kind === 'hours') streams = streams.filter(function (s) { return s === BCL_SHIFT || s === 'Uber' || s === 'Lyft'; });
    var stream = streams[0];
    if (!stream) {
      result.errors.push('Say which job to change.');
      return result;
    }

    members.forEach(function (member) {
      var entry = pool.filter(function (e) { return e.member === member && e.stream === stream && e.date === dateISO; })[0];
      if (!entry && stream === BCL_SHIFT) {
        entry = pool.filter(function (e) { return e.member === member && e.date === dateISO && (e.stream === BCL_SHIFT || e.stream === BCL_BW); })[0];
        if (entry && target.kind === 'hours') stream = BCL_SHIFT;
      }
      if (!entry || entry.stream !== stream && !(target.kind === 'hours' && entry.stream === BCL_SHIFT)) {
        var exact = pool.filter(function (e) { return e.member === member && e.stream === stream && e.date === dateISO; })[0];
        entry = exact || null;
      }
      if (!entry) {
        result.errors.push('No saved ' + member + ' • ' + stream + ' entry on ' + dateISO + ' to change. Nothing was saved — log it as a new entry if you want to add it.');
        return;
      }
      var item = {
        op: 'update',
        date: entry.date,
        dateLabel: saidDate ? 'the date you said' : 'the open day',
        member: entry.member,
        stream: entry.stream,
        mode: 'replace',
        previous: { amount: Number(entry.amount) || 0, hours: entry.hours, rate: entry.rate, isHourly: Boolean(entry.isHourly) }
      };
      if (target.kind === 'hours') {
        if (entry.stream === BCL_SHIFT || entry.isHourly) {
          if (!(target.value >= 0 && target.value <= 24)) {
            result.errors.push(member + ' • ' + entry.stream + ': ' + target.value + ' hours in one day looks wrong — not changed.');
            return;
          }
          var rate = Number(entry.rate) > 0 ? Number(entry.rate) : (Number(ctx.rates && ctx.rates[member]) > 0 ? Number(ctx.rates[member]) : bclDefaultRate(member));
          item.isHourly = true;
          item.hours = round2(target.value);
          item.rate = rate;
          item.rateSource = Number(entry.rate) > 0 ? 'the rate already saved on this entry' : member + "'s saved rate";
          item.amount = round2(item.hours * rate);
        } else if (entry.stream === 'Uber' || entry.stream === 'Lyft') {
          if (!(target.value > 0 && target.value <= 24)) {
            result.errors.push(member + ' • ' + entry.stream + ': hours must be between 0 and 24.');
            return;
          }
          item.isHourly = false;
          item.keepHours = round2(target.value);
          item.hours = item.keepHours;
          item.amount = round2(entry.amount);
          item.notesHoursOnly = true;
        } else {
          result.errors.push(member + ' • ' + entry.stream + ' is not tracked in hours — say a dollar amount (“to 80”).');
          return;
        }
      } else {
        if (!(target.value > 0) || target.value > 1000000) {
          result.errors.push(member + ' • ' + entry.stream + ': that amount looks wrong — not changed.');
          return;
        }
        if (entry.stream === BCL_SHIFT || entry.isHourly) {
          result.errors.push(member + ' • BC Liquor shift is hours × rate. Say “to 5 hours”, or name the bi-weekly paycheque.');
          return;
        }
        item.isHourly = false;
        item.amount = round2(target.value);
        if (Number(entry.hours) > 0) item.keepHours = Number(entry.hours);
      }
      result.items.push(item);
    });
    return result;
  }

  /**
   * Answer a structured question from saved entries. Pure.
   * q: { period:{start,end}, members:[], streams:[], weekday, weekdayCheck }
   * Returns the same shape the assistant card renders.
   */
  function answerQuestion(entries, q, todayISO) {
    var list = Array.isArray(entries) ? entries : Object.keys(entries || {}).map(function (k) { return entries[k]; });
    var start = q.period.start;
    var end = q.period.end;
    var members = q.members || [];
    var streams = q.streams || [];
    var records = list.filter(function (e) {
      if (!e || e.deleted === true || e.logged === false) return false;
      if (!(e.date >= start && e.date <= end)) return false;
      if (members.length && members.indexOf(e.member) === -1) return false;
      if (streams.length && streams.indexOf(e.stream) === -1) return false;
      return (Number(e.amount) || 0) > 0 || (Number(e.hours) || 0) > 0;
    }).sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.member).localeCompare(String(b.member));
    });
    var totalCents = 0;
    var hours = 0;
    var byMember = {};
    var byStream = {};
    records.forEach(function (e) {
      var cents = Math.round((Number(e.amount) || 0) * 100);
      totalCents += cents;
      hours += Number(e.hours) || 0;
      byMember[e.member] = (byMember[e.member] || 0) + cents;
      byStream[e.stream] = (byStream[e.stream] || 0) + cents;
    });
    function fromCents(map) {
      var out = {};
      Object.keys(map).forEach(function (k) { out[k] = map[k] / 100; });
      return out;
    }
    var check = null;
    if (q.weekdayCheck && q.weekday !== null && q.weekday !== undefined) {
      var days = [];
      var d = start;
      var stop = end < todayISO ? end : todayISO;
      while (d <= stop) {
        if (dow(d) === q.weekday) days.push(d);
        d = shiftISO(d, 1);
      }
      var who = members.length ? members : MEMBERS.map(function (m) { return m.name; });
      var rows = days.map(function (day) {
        var dayRecs = list.filter(function (e) {
          return e && e.date === day && who.indexOf(e.member) !== -1 && (!streams.length || streams.indexOf(e.stream) !== -1);
        });
        var amt = dayRecs.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0);
        amt = Math.round(amt * 100) / 100;
        var status = amt > 0 ? 'logged' : (dayRecs.length ? 'zero' : 'missing');
        return { day: day, amt: amt, status: status };
      });
      check = { weekday: q.weekday, who: who, rows: rows, missing: rows.filter(function (r) { return r.status !== 'logged'; }) };
    }
    return {
      records: records,
      total: totalCents / 100,
      hours: hours,
      byMember: fromCents(byMember),
      byStream: fromCents(byStream),
      check: check
    };
  }

  function eachActive(entries, fn) {
    var list = Array.isArray(entries) ? entries : Object.keys(entries || {}).map(function (k) { return entries[k]; });
    list.forEach(function (e) {
      if (!e || e.deleted === true || e.logged === false) return;
      if (!((Number(e.amount) || 0) > 0 || (Number(e.hours) || 0) > 0)) return;
      fn(e);
    });
  }

  function monthlyTrend(entries, todayISO, count) {
    var n = count || 12;
    var y = Number(todayISO.slice(0, 4));
    var m0 = Number(todayISO.slice(5, 7)) - 1;
    var short = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var rows = [];
    var index = {};
    for (var i = n - 1; i >= 0; i--) {
      var dt = new Date(Date.UTC(y, m0 - i, 1));
      var key = dt.getUTCFullYear() + '-' + ('0' + (dt.getUTCMonth() + 1)).slice(-2);
      rows.push({ key: key, label: short[dt.getUTCMonth()], total: 0 });
      index[key] = rows.length - 1;
    }
    eachActive(entries, function (e) {
      var key = String(e.date || '').slice(0, 7);
      if (index[key] == null) return;
      rows[index[key]].total += Number(e.amount) || 0;
    });
    rows.forEach(function (r) { r.total = Math.round(r.total * 100) / 100; });
    return rows;
  }

  function groupTotals(entries, field, start, end) {
    var map = {};
    eachActive(entries, function (e) {
      if (start && String(e.date) < start) return;
      if (end && String(e.date) > end) return;
      var k = e[field] || 'Other';
      map[k] = (map[k] || 0) + (Number(e.amount) || 0);
    });
    return Object.keys(map).map(function (k) {
      return { label: k, total: Math.round(map[k] * 100) / 100 };
    }).sort(function (a, b) { return b.total - a.total || String(a.label).localeCompare(String(b.label)); });
  }

  function xmlEscape(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function columnChartSvg(rows, opts) {
    opts = opts || {};
    var w = 640, h = 168, padB = 22, padT = 8;
    var list = rows || [];
    var max = 0;
    list.forEach(function (r) { if (r.total > max) max = r.total; });
    if (!(max > 0)) {
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' 40" width="100%" role="img" aria-label="' + xmlEscape(opts.title || 'Chart') + '"><text x="0" y="18" font-size="12" fill="#64748b">No income in this range yet.</text></svg>';
    }
    var slot = w / Math.max(list.length, 1);
    var innerH = h - padB - padT;
    var parts = list.map(function (r, i) {
      var bh = Math.max(1, Math.round(innerH * (r.total / max)));
      var bw = Math.max(slot - 8, 2);
      var x = i * slot + 4;
      var y = padT + (innerH - bh);
      return '<g><title>' + xmlEscape((r.key || r.label) + ': $' + r.total.toFixed(2)) + '</title><rect x="' + x + '" y="' + y + '" width="' + bw + '" height="' + bh + '" rx="3" fill="#059669"></rect><text x="' + (x + bw / 2) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="10" fill="#475569">' + xmlEscape(r.label) + '</text></g>';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" width="100%" role="img" aria-label="' + xmlEscape(opts.title || 'Monthly trend') + '">' + parts + '</svg>';
  }

  function barChartSvg(rows, opts) {
    opts = opts || {};
    var list = rows || [];
    if (!list.length) {
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 40" width="100%" role="img" aria-label="' + xmlEscape(opts.title || 'Chart') + '"><text x="0" y="18" font-size="12" fill="#64748b">No income in this range yet.</text></svg>';
    }
    var w = 640, rowH = 26, labelW = 168;
    var h = list.length * rowH + 8;
    var max = 0;
    list.forEach(function (r) { if (r.total > max) max = r.total; });
    if (!(max > 0)) max = 1;
    var parts = list.map(function (r, i) {
      var bw = Math.round(((w - labelW - 78) * r.total) / max);
      var y = 4 + i * rowH;
      var label = String(r.label || '');
      var short = label.length > 22 ? label.slice(0, 21) + '…' : label;
      return '<g><title>' + xmlEscape(label + ': $' + r.total.toFixed(2)) + '</title><text x="0" y="' + (y + 15) + '" font-size="11" fill="#334155">' + xmlEscape(short) + '</text><rect x="' + labelW + '" y="' + y + '" width="' + Math.max(bw, 2) + '" height="16" rx="4" fill="' + (opts.color || '#0f766e') + '"></rect><text x="' + (labelW + Math.max(bw, 2) + 6) + '" y="' + (y + 13) + '" font-size="11" fill="#0f172a">$' + r.total.toFixed(2) + '</text></g>';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" width="100%" role="img" aria-label="' + xmlEscape(opts.title || 'Breakdown') + '">' + parts + '</svg>';
  }

  function goalProgress(income, goal) {
    var earned = Math.round((Number(income) || 0) * 100) / 100;
    var g = Math.round((Number(goal) || 0) * 100) / 100;
    if (!(g > 0)) return { earned: earned, goal: 0, ratio: 0, pct: 0, set: false, over: false };
    var ratio = earned / g;
    return {
      earned: earned,
      goal: g,
      ratio: ratio,
      pct: Math.max(0, Math.min(100, ratio * 100)),
      set: true,
      over: earned > g
    };
  }

  function perHour(amount, hours) {
    var h = Number(hours) || 0;
    var a = Number(amount) || 0;
    if (!(h > 0) || !(a > 0)) return null;
    return Math.round((a / h) * 100) / 100;
  }

  function fuelInRange(vehicles, start, end) {
    var teslaKwh = 0, teslaCost = 0, camryLiters = 0, camryCost = 0;
    Object.keys(vehicles || {}).forEach(function (date) {
      if (start && date < start) return;
      if (end && date > end) return;
      var v = vehicles[date] || {};
      teslaKwh += Number(v.tesla && v.tesla.kwh) || 0;
      teslaCost += Number(v.tesla && v.tesla.cost) || 0;
      camryLiters += Number(v.camry && v.camry.liters) || 0;
      camryCost += Number(v.camry && v.camry.cost) || 0;
    });
    var round = function (n) { return Math.round(n * 100) / 100; };
    return {
      teslaKwh: round(teslaKwh),
      teslaCost: round(teslaCost),
      camryLiters: round(camryLiters),
      camryCost: round(camryCost),
      fuel: round(teslaCost + camryCost)
    };
  }

  function netAfterFuel(income, fuel) {
    return Math.round(((Number(income) || 0) - (Number(fuel) || 0)) * 100) / 100;
  }

  function csvCell(value) {
    var s = value === null || value === undefined ? '' : String(value);
    if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** All entries as CSV: date, member, stream, hours, amount, notes. Pure. */
  function entriesToCsv(entries) {
    var list = Array.isArray(entries) ? entries.slice() : Object.keys(entries || {}).map(function (k) { return entries[k]; });
    list = list.filter(function (e) { return e && e.deleted !== true && e.logged !== false; });
    list.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.member !== b.member) return String(a.member).localeCompare(String(b.member));
      return String(a.stream).localeCompare(String(b.stream));
    });
    var lines = ['date,member,stream,hours,amount,notes'];
    list.forEach(function (e) {
      var hours = (e.hours === null || e.hours === undefined || e.hours === '') ? '' : e.hours;
      var amount = (Math.round((Number(e.amount) || 0) * 100) / 100).toFixed(2);
      lines.push([csvCell(e.date), csvCell(e.member), csvCell(e.stream), csvCell(hours), csvCell(amount), csvCell(e.note || e.notes || '')].join(','));
    });
    return lines.join('\n');
  }

  /** Auto-register only after the owner already granted permission. Never implies a prompt. */
  function pushShouldAutoRegister(opts) {
    opts = opts || {};
    if (opts.supported === false) return false;
    if (!opts.syncConnected) return false;
    if (opts.optedOut) return false;
    return opts.permission === 'granted';
  }

  function pushStatusText(opts) {
    opts = opts || {};
    if (opts.supported === false) return 'This browser cannot receive web push. ntfy reminders still work.';
    if (!opts.syncConnected) return 'Connect Cloud Sync first, then enable notifications.';
    if (opts.permission === 'denied') return 'Notifications are blocked. Allow them in Chrome site settings, then try again.';
    if (opts.optedOut) return 'Notifications are off on this phone. ntfy reminders are unchanged.';
    if (opts.permission !== 'granted') return 'Not subscribed on this phone yet.';
    if (!opts.hasBrowserSub) return 'Permission is granted, but this phone has no push subscription yet. Open the app again, or tap Enable.';
    if (opts.serverRegistered === false) return 'This phone is not registered on the server. Reminders cannot reach it until it registers. Keep the app open for a moment, or tap Enable.';
    if (opts.serverRegistered === true) return 'This phone is registered. Reminders can show up as app notifications.';
    return 'This phone is subscribed. Checking the server…';
  }

  return {
    BCL_SHIFT: BCL_SHIFT,
    BCL_BW: BCL_BW,
    BCL_DEFAULT_RATES: BCL_DEFAULT_RATES,
    BCL_OTHER_DEFAULT_RATE: BCL_OTHER_DEFAULT_RATE,
    bclDefaultRate: bclDefaultRate,
    isFactoryBclRate: isFactoryBclRate,
    migrateBclDefaultRates: migrateBclDefaultRates,
    MEMBERS: MEMBERS.map(function (m) { return m.name; }),
    normalize: normalize,
    parseMutation: parseMutation,
    shiftISO: shiftISO,
    answerQuestion: answerQuestion,
    goalProgress: goalProgress,
    perHour: perHour,
    fuelInRange: fuelInRange,
    netAfterFuel: netAfterFuel,
    entriesToCsv: entriesToCsv,
    monthlyTrend: monthlyTrend,
    groupTotals: groupTotals,
    columnChartSvg: columnChartSvg,
    barChartSvg: barChartSvg,
    pushShouldAutoRegister: pushShouldAutoRegister,
    pushStatusText: pushStatusText
  };
});
