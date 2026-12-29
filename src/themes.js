// Guesses an article's main theme by counting telling words. It runs on the device,
// so nothing is sent anywhere. The reader's own choice (article.theme) always wins.
export const OTHER = 'Other';

const WORDS = {
  Art: `art artist artwork artistic painting painter sculpture sculptor gallery museum exhibition curator photography
    photographer photograph illustration illustrator drawing sketch canvas aesthetic generative typography designer
    architecture architect mural collage nft watercolor portrait printmaking ceramics biennale`,
  Productivity: `productivity productive habit focus procrastination procrastinate routine workflow todo task prioritize
    priority goal deadline distraction calendar pomodoro notetaking organize organized planner burnout discipline
    motivation efficiency multitasking inbox willpower journaling mindset`,
  Technology: `technology software programming programmer developer code coding javascript python api app algorithm
    computer computing ai chatbot llm robot robotics cybersecurity encryption database server browser smartphone
    chip semiconductor startup github linux internet automation gadget opensource runtime`,
  Business: `business company revenue profit market marketing investor investment invest stock finance financial economy
    economic economics bank banking inflation ceo founder entrepreneur sales customer brand pricing valuation
    acquisition shareholder tax budget wealth retail venture`,
  Science: `science scientist scientific research researcher physics physicist chemistry biology biologist astronomy
    astronomer planet galaxy universe quantum gene genetic dna evolution species climate experiment laboratory
    telescope nasa fossil mathematics mathematician molecule ecosystem neuroscience`,
  Health: `health healthy medical medicine doctor patient disease exercise fitness workout nutrition diet sleep therapy
    therapist anxiety depression wellness meditation hospital symptom vaccine cancer protein vitamin muscle
    cardiovascular longevity obesity`,
  'Politics & Society': `politics political politician election vote voter senate senator congress president government
    governor parliament minister policy democracy democrat republican campaign law court legislation war military
    immigration protest activist rights diplomacy sanctions geopolitics candidate`,
  Culture: `culture book novel novelist author fiction poetry poet literature literary film movie cinema director actor
    music musician album song concert theater theatre television memoir essay philosophy philosopher history
    historian celebrity fashion podcast`,
  'Food & Travel': `food recipe cook cooking chef restaurant kitchen ingredient bake baking flavor flour garlic butter
    sauce wine coffee travel traveler traveller trip hotel flight airport destination tourism tourist itinerary
    beach hiking passport backpacking`,
};
export const THEMES = Object.keys(WORDS);

const themeByWord = new Map();
for (const [theme, words] of Object.entries(WORDS)) for (const w of words.split(/\s+/)) themeByWord.set(w, theme);
function lookup(word) {
  return themeByWord.has(word) ? word
    : themeByWord.has(word.replace(/s$/, '')) ? word.replace(/s$/, '')
    : themeByWord.has(word.replace(/ies$/, 'y')) ? word.replace(/ies$/, 'y') : null;
}
function countWords(text = '') {
  const counts = new Map();
  const words = text.toLowerCase().match(/\p{L}+/gu) || [];
  for (const word of words) {
    const known = lookup(word);
    if (known) counts.set(known, (counts.get(known) || 0) + 1);
  }
  return { counts, total: words.length };
}

export function guessTheme({ title, excerpt, text }) {
  const scores = Object.fromEntries(THEMES.map((t) => [t, 0]));
  const add = ({ counts }, weigh) => counts.forEach((n, word) => (scores[themeByWord.get(word)] += weigh(n)));
  add(countWords(title), () => 4);
  add(countWords(excerpt), () => 2);
  const body = countWords(text?.slice(0, 40_000));
  // Long articles mention a bit of everything, so what counts is how dense the words are.
  add(body, (n) => Math.sqrt(n) * Math.min(1, 500 / Math.max(1, body.total)) * 2);
  const [best, score] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
  return score >= 4 ? best : OTHER;
}

const guesses = new Map();
export function themeOf(article) {
  if (article.theme) return article.theme;
  if (article.kind === 'pdf') return OTHER; // only its file name is known
  const key = `${article.id} ${article.version || 0}`;
  if (!guesses.has(key)) guesses.set(key, guessTheme(article));
  return guesses.get(key);
}
