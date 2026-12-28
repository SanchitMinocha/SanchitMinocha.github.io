import { PROFILE_FACTS } from './knowledge.mjs';

// Resolve only short, unambiguous combinations of public profile fields.
// Unknown terms (including project names and historical qualifiers) go to search.
const fields = {
  residence: 'live lives living reside resides residence',
  workplace: 'work works working workplace employed employment employer job',
  appointment: 'role designation position title appointment affiliation faculty professor postdoc',
  office: 'office room building',
  collaborators: 'collaborators colleagues teammates',
  contact: 'email contact',
  location: 'where city location located based',
  availability: 'whereabouts currently now today right present moment'
};
const vocabulary = new Map(Object.entries(fields).flatMap(([key, words]) =>
  words.split(' ').map(word => [word, key])));
const filler = new Set('a an the s in of at on to his he is it does do doe what which who and or with there sanchit minocha please tell me can you hi hey baby so would be probably'.split(' '));

export function directProfile(messages) {
  const words = messages.at(-1).content.toLowerCase().match(/[a-z0-9]+/g) || [];
  if (words.includes('you') && !words.some(word => ['sanchit', 'his', 'he'].includes(word))) return null;
  const terms = words.filter(word => !filler.has(word));
  const requested = new Set(terms.map(word => vocabulary.get(word)));
  if (requested.has(undefined) || words.length > 18) return null;
  if (requested.has('workplace') && (words.includes('on') ||
      (words.includes('what') && !words.includes('job') && !words.includes('employer') && !words.includes('workplace')))) return null;
  const has = key => requested.has(key);
  const facts = new Set();
  if (has('residence')) facts.add('residence');
  if (has('office')) facts.add('office');
  if (has('contact')) facts.add('contact');
  if (has('collaborators') || (has('workplace') && words.includes('with') && words.includes('who'))) {
    facts.add('collaborators');
  } else if (has('workplace') || has('appointment')) {
    facts.add('appointment');
    if (has('workplace') || has('location')) facts.add('workplace');
  }
  if (!facts.size && (has('location') || terms.includes('whereabouts'))) {
    facts.add('residence');
    facts.add('workplace');
    if (has('availability')) facts.add('availability');
  }
  if (!facts.size && words.includes('there') && messages.length > 1) {
    const previous = messages.slice(0, -1).findLast(item => item.role === 'user');
    if (previous && directProfile([previous])?.some(key => ['residence', 'office', 'workplace'].includes(key))) {
      facts.add('availability');
    }
  }
  return facts.size ? [...facts] : null;
}

export function renderFacts(keys) {
  return [...new Set(keys)].map(key => PROFILE_FACTS[key]).join(' ');
}
