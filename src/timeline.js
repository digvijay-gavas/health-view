const DAY = 86_400_000;
const relative = new Intl.RelativeTimeFormat(undefined, {numeric: 'auto'});
const absolute = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC'});

export const dayNumber = date => Date.parse(date + 'T00:00:00Z') / DAY;
export const dateFromDay = value => new Date(Math.floor(value) * DAY).toISOString().slice(0, 10);
export const today = () => {
  const now = new Date();
  return dayNumber(new Date(now - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10));
};
export const dayLabel = value => absolute.format(Math.floor(value) * DAY);
export const positionOf = fact => (dayNumber(fact.start) + dayNumber(fact.end)) / 2;

export function relativeLabel(value, base = today()) {
  const days = Math.round(value - base);
  const distance = Math.abs(days);
  const [size, unit] = distance < 14 ? [1, 'day'] : distance < 60 ? [7, 'week']
    : distance < 730 ? [30.44, 'month'] : [365.25, 'year'];
  return relative.format(Math.sign(days) * Math.round(distance / size), unit);
}

const wording = {
  symptom: ['symptom', 'symptoms'], test: ['test', 'tests'], weight: ['weigh-in', 'weigh-ins'],
  exercise: ['workout', 'workouts'], dose: ['dose taken', 'doses taken'],
  prescription: ['prescription', 'prescriptions'], treatment: ['treatment entry', 'treatment entries'],
  consultation: ['visit', 'visits'], followup: ['follow-up', 'follow-ups'],
  meal: ['meal entry', 'meal entries'], fast: ['fast', 'fasts'], context: ['note', 'notes'],
  episode: ['episode', 'episodes'],
};

const family = {
  symptom: 'Symptoms', test: 'Tests', weight: 'Weight', exercise: 'Exercise',
  dose: 'Medication', prescription: 'Medication', treatment: 'Medication',
  meal: 'Nutrition', fast: 'Nutrition', consultation: 'Care', followup: 'Care', context: 'Notes', episode: 'Summary',
};

// Readings taken most days (weight first). They sit on the line as small daily dots instead of
// competing with events, and join an event's marker when they fall on the same spot.
export const ROUTINE = new Set(['weight']);
const isRoutine = fact => ROUTINE.has(fact.type);

const brief = (text, max = 20) => {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf(' ', max - 1);
  return text.slice(0, cut > 8 ? cut : max - 1).replace(/[\s,;:.\-–]+$/, '') + '…';
};

function readings(facts) {
  const values = facts.flatMap(fact => fact.measurements?.[0] ? [fact.measurements[0]] : []);
  if (values.length !== facts.length || new Set(values.map(m => m.unit)).size !== 1) return '';
  const low = Math.min(...values.map(m => m.value)), high = Math.max(...values.map(m => m.value));
  return (low === high ? String(low) : low + '–' + high) + ' ' + values[0].unit;
}

export function describeGroup(facts) {
  if (facts.length === 1) return {label: facts[0].title, counts: '', type: facts[0].type};
  const counts = new Map();
  for (const fact of facts) counts.set(fact.type, (counts.get(fact.type) ?? 0) + 1);
  const categories = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const summary = categories.map(type => {
    const count = counts.get(type);
    return count + ' ' + wording[type][count === 1 ? 0 : 1];
  });
  const counted = summary.join(' · ');
  const events = facts.filter(fact => !isRoutine(fact));
  const routine = facts.filter(isRoutine);
  const routineCount = routine.length === 1 ? routine[0].title : routine.length + ' ' + wording[routine[0]?.type ?? 'weight'][1];
  if (!events.length) return {label: [routineCount, routine.length > 1 && readings(routine)].filter(Boolean).join(' '), counts: counted, type: categories[0]};
  // Name what was combined: distinct titles, taking one from each family in turn (largest first)
  // so the label samples every kind of fact, then say how many other items there are.
  const byFamily = new Map();
  for (const fact of events) {
    const titles = byFamily.get(family[fact.type]) ?? byFamily.set(family[fact.type], []).get(family[fact.type]);
    if (!titles.includes(fact.title)) titles.push(fact.title);
  }
  const queues = [...byFamily.values()].sort((a, b) => b.length - a.length);
  const picked = [];
  for (let round = 0; picked.length < 2 && queues.some(queue => queue.length > round); round++) {
    for (const queue of queues) if (picked.length < 2 && queue[round] !== undefined) picked.push(queue[round]);
  }
  const distinct = queues.reduce((total, queue) => total + queue.length, 0);
  const label = picked.map(title => brief(title)).join(', ') + (distinct > picked.length ? ' +' + (distinct - picked.length) + ' more' : '')
    + (routine.length ? ' · ' + routineCount : '');
  const families = new Set(events.map(fact => family[fact.type]));
  const eventTypes = [...new Set(events.map(fact => fact.type))];
  return {label, counts: counted, type: families.size === 1 ? eventTypes[0] : 'mixed'};
}

// Episodes are written summaries of a period (drafted outside the app, stored like any fact).
// They are not markers themselves: a group of facts inside one takes the episode's title, so a
// zoomed-out view reads as what happened rather than a list of item names.
const inside = (episode, day) => day >= dayNumber(episode.start) && day < dayNumber(episode.end) + 1;
const spanOf = episode => dayNumber(episode.end) - dayNumber(episode.start);

export function episodeFor(items, episodes) {
  const days = items.filter(fact => fact.start).map(positionOf);
  if (!days.length || !episodes.length) return null;
  const share = episode => days.filter(day => inside(episode, day)).length / days.length;
  // The narrowest episode that holds nearly all of the group; otherwise two that together do.
  const single = episodes.filter(episode => share(episode) >= .75).sort((a, b) => spanOf(a) - spanOf(b))[0];
  // A pair of narrower episodes beats one much broader episode (an overview), so zooming in
  // moves from the overview to the chapters inside it.
  const ranked = episodes.filter(episode => share(episode) >= .2).sort((a, b) => spanOf(a) - spanOf(b));
  let pair = null;
  for (const [i, first] of ranked.entries()) {
    for (const second of ranked.slice(i + 1)) {
      if (days.filter(day => inside(first, day) || inside(second, day)).length / days.length < .75) continue;
      const width = Math.max(dayNumber(first.end), dayNumber(second.end)) - Math.min(dayNumber(first.start), dayNumber(second.start));
      if (!pair || width < pair.width) pair = {width, episodes: [first, second].sort((a, b) => a.start.localeCompare(b.start))};
    }
  }
  if (pair && (!single || pair.width * 2 < spanOf(single))) {
    return {title: pair.episodes[0].title + ' → ' + pair.episodes[1].title, episodes: pair.episodes};
  }
  return single ? {title: single.title, episodes: [single]} : null;
}

export function markers(facts, start, end, length, vertical) {
  const episodes = facts.filter(fact => fact.type === 'episode' && fact.start);
  facts = facts.filter(fact => fact.type !== 'episode');
  const scale = length / (end - start);
  const distance = vertical ? 48 : 44;
  const entries = facts.filter(fact => fact.start && dayNumber(fact.end) >= start && dayNumber(fact.start) <= end)
    .map(fact => ({fact, day: Math.max(start, Math.min(end, positionOf(fact)))}))
    .sort((a, b) => a.day - b.day || a.fact.factId.localeCompare(b.fact.factId));
  const grouped = [];
  for (const entry of entries.filter(entry => !isRoutine(entry.fact))) {
    const last = grouped.at(-1);
    if (last && (entry.day - last.first) * scale < distance) {
      last.items.push(entry.fact);
      last.sum += entry.day;
    } else {
      grouped.push({first: entry.day, sum: entry.day, items: [entry.fact]});
    }
  }
  const spaced = [];
  for (const group of grouped) {
    const last = spaced.at(-1);
    if (last && (group.sum / group.items.length - last.sum / last.items.length) * scale < 44) {
      last.items.push(...group.items);
      last.sum += group.sum;
    } else {
      spaced.push(group);
    }
  }
  const contextual = group => group.items.every(fact => ['context', 'followup'].includes(fact.type));
  const hasMajor = spaced.some(group => !contextual(group));
  const events = spaced.filter(group => !(end - start > 400 && hasMajor && contextual(group)))
    .map(group => ({day: group.sum / group.items.length, items: group.items}));
  // A routine reading under an event marker joins it; the rest become daily dots, merged only
  // when they would sit closer than a few pixels apart.
  const daily = [];
  for (const entry of entries.filter(entry => isRoutine(entry.fact))) {
    const host = events.find(group => Math.abs(group.day - entry.day) * scale < distance / 2);
    if (host) { host.items.push(entry.fact); continue; }
    const last = daily.at(-1);
    if (last && (entry.day - last.first) * scale < 8) last.items.push(entry.fact), last.days.push(entry.day);
    else daily.push({first: entry.day, days: [entry.day], items: [entry.fact]});
  }
  const shape = (group, extra) => ({...group, offset: (group.day - start) * scale, ...describeGroup(group.items), ...extra});
  const summarised = group => {
    const shaped = shape(group);
    const events = group.items.filter(fact => !isRoutine(fact));
    const match = events.length > 1 && episodeFor(events, episodes);
    return match ? {...shaped, label: match.title, episodes: match.episodes} : shaped;
  };
  return [...events.map(summarised),
    ...daily.map(({days, items}) => shape({day: days.reduce((a, b) => a + b, 0) / days.length, items}, {daily: true}))]
    .sort((a, b) => a.day - b.day);
}
