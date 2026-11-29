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
};

const family = {
  symptom: 'Symptoms', test: 'Tests', weight: 'Weight', exercise: 'Exercise',
  dose: 'Medication', prescription: 'Medication', treatment: 'Medication',
  meal: 'Nutrition', fast: 'Nutrition', consultation: 'Care', followup: 'Care', context: 'Notes',
};

export function describeGroup(facts) {
  if (facts.length === 1) return {label: facts[0].title, counts: '', type: facts[0].type};
  const counts = new Map();
  for (const fact of facts) counts.set(fact.type, (counts.get(fact.type) ?? 0) + 1);
  const categories = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  const summary = categories.map(type => {
    const count = counts.get(type);
    return count + ' ' + wording[type][count === 1 ? 0 : 1];
  });
  const families = [...new Set(categories.map(type => family[type]))];
  const label = categories.length === 1 ? summary[0] : families.length <= 2 ? families.join(' + ') : 'Mixed activity';
  return {label, counts: summary.join(' · '), type: families.length === 1 ? categories[0] : 'mixed'};
}

export function markers(facts, start, end, length, vertical) {
  const scale = length / (end - start);
  const distance = vertical ? 48 : 44;
  const entries = facts.filter(fact => fact.start && dayNumber(fact.end) >= start && dayNumber(fact.start) <= end)
    .map(fact => ({fact, day: Math.max(start, Math.min(end, positionOf(fact)))}))
    .sort((a, b) => a.day - b.day || a.fact.factId.localeCompare(b.fact.factId));
  const grouped = [];
  for (const entry of entries) {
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
  return spaced.filter(group => !(end - start > 400 && hasMajor && contextual(group)))
    .map(({sum, items}) => {
      const day = sum / items.length;
      return {day, items, offset: (day - start) * scale, ...describeGroup(items)};
    });
}
