// Hindi in Devanagari, written the way people type it in English letters: "मुझे दो डोसा" becomes "mujhe do dosa".
// Genie's checks read English letters, and mixed sentences are easier to read in one script. Both the server and the
// browser use this file, so what the user reads before sending is what the checks read. Text in English letters is
// returned as it is.

/** Common words whose usual spelling does not follow from the letters, and English words that Hindi borrowed. */
const KNOWN = new Map(
  Object.entries({
    // Everyday words
    में: "mein",
    मैं: "main",
    मे: "mein",
    है: "hai",
    हैं: "hain",
    हूँ: "hoon",
    हूं: "hoon",
    हाँ: "haan",
    हां: "haan",
    नहीं: "nahi",
    नही: "nahi",
    ना: "na",
    न: "na",
    मत: "mat",
    और: "aur",
    या: "ya",
    यह: "yeh",
    ये: "yeh",
    वह: "woh",
    वो: "woh",
    को: "ko",
    जी: "ji",
    मुझे: "mujhe",
    मुझको: "mujhko",
    हमें: "humein",
    हम: "hum",
    आप: "aap",
    आपका: "aapka",
    आपकी: "aapki",
    आपके: "aapke",
    चाहिए: "chahiye",
    चाहिये: "chahiye",
    दीजिए: "dijiye",
    दीजिये: "dijiye",
    कीजिए: "kijiye",
    कीजिये: "kijiye",
    दिखाइए: "dikhaiye",
    कुछ: "kuch",
    क्या: "kya",
    क्यों: "kyun",
    अच्छा: "accha",
    अच्छी: "acchi",
    ठीक: "theek",
    बस: "bas",
    बिना: "bina",
    अंदर: "andar",
    कम: "kam",
    से: "se",
    तक: "tak",
    नीचे: "neeche",
    रुपये: "rupaye",
    रुपए: "rupaye",
    रूपये: "rupaye",
    रूपए: "rupaye",
    रुपया: "rupaya",
    रद्द: "cancel",
    जगह: "jagah",
    तीखा: "teekha",
    मीठा: "meetha",
    // Numbers
    एक: "ek",
    दो: "do",
    तीन: "teen",
    चार: "char",
    पांच: "paanch",
    पाँच: "paanch",
    छह: "chhe",
    छः: "chhe",
    छे: "chhe",
    सात: "saat",
    आठ: "aath",
    नौ: "nau",
    दस: "das",
    सौ: "sau",
    हज़ार: "hazaar",
    हजार: "hazaar",
    डेढ़: "dedh",
    ढाई: "dhai",
    साढ़े: "saadhe",
    // Ordering
    कार्ट: "cart",
    ऑर्डर: "order",
    आर्डर: "order",
    ऐड: "add",
    एड: "add",
    एैड: "add",
    कैंसिल: "cancel",
    कैंसल: "cancel",
    प्लेस: "place",
    कन्फर्म: "confirm",
    कंफर्म: "confirm",
    रिमूव: "remove",
    क्लियर: "clear",
    प्लीज़: "please",
    प्लीज: "please",
    येस: "yes",
    नो: "no",
    रेस्टोरेंट: "restaurant",
    मेन्यू: "menu",
    बजट: "budget",
    प्रोफाइल: "profile",
    प्रोफ़ाइल: "profile",
    एलर्जी: "allergy",
    एलर्जिक: "allergic",
    डाइट: "diet",
    मिनट: "minute",
    डिलीवरी: "delivery",
    फ्री: "free",
    सेफ: "safe",
    सेफ़: "safe",
    सुरक्षित: "surakshit",
    // Food
    डोसा: "dosa",
    दोसा: "dosa",
    मसाला: "masala",
    मैसूर: "mysore",
    इडली: "idli",
    वड़ा: "vada",
    बिरयानी: "biryani",
    बिरियानी: "biryani",
    पनीर: "paneer",
    चिकन: "chicken",
    मटन: "mutton",
    एग: "egg",
    बटर: "butter",
    नान: "naan",
    रोटी: "roti",
    राइस: "rice",
    फ्राइड: "fried",
    टिक्का: "tikka",
    करी: "curry",
    समोसा: "samosa",
    पिज़्ज़ा: "pizza",
    पिज्जा: "pizza",
    बर्गर: "burger",
    नूडल्स: "noodles",
    केक: "cake",
    आइसक्रीम: "ice cream",
    जामुन: "jamun",
    गुलाब: "gulab",
    वेज: "veg",
    नॉनवेज: "non veg",
    जैन: "jain",
    स्पाइसी: "spicy",
    स्वीट: "sweet",
    लाइट: "light",
    पीनट: "peanut",
    नट्स: "nuts",
    ग्लूटेन: "gluten",
    डेयरी: "dairy",
    मिल्क: "milk",
    आलू: "aloo",
    भाजी: "bhaji",
    भटूरे: "bhature",
    भेल: "bhel",
    ब्राउनी: "brownie",
    चाट: "chaat",
    चिक्की: "chikki",
    चिली: "chilli",
    चॉकलेट: "chocolate",
    छोले: "chole",
    क्रैब: "crab",
    कस्टर्ड: "custard",
    दाल: "dal",
    दम: "dum",
    फिश: "fish",
    फ्रूट: "fruit",
    फ्राई: "fry",
    ग्रिल्ड: "grilled",
    हक्का: "hakka",
    हैदराबादी: "hyderabadi",
    जीरा: "jeera",
    जोश: "josh",
    रोगन: "rogan",
    कड़ाही: "kadai",
    कढ़ाई: "kadai",
    काठी: "kathi",
    खिचड़ी: "khichdi",
    लेमन: "lemon",
    मखनी: "makhani",
    मंचूरियन: "manchurian",
    मेदु: "medu",
    मेदू: "medu",
    पानी: "pani",
    पाव: "pav",
    पराठा: "paratha",
    प्रॉन: "prawn",
    पूरी: "puri",
    रसमलाई: "rasmalai",
    रवा: "rava",
    रोल: "roll",
    सलाद: "salad",
    सांभर: "sambar",
    सांबर: "sambar",
    शेज़वान: "schezwan",
    थाली: "thali",
    उपमा: "upma",
    मूंगफली: "moongphali",
    मूँगफली: "moongphali",
    दूध: "doodh",
    अंडा: "anda",
    अंडे: "ande",
    काजू: "kaju",
    बादाम: "badam",
    झींगा: "jhinga",
    सोया: "soya",
  }).map(([word, roman]) => [word.normalize("NFD"), roman]),
);

/** @type {Record<string, string>} */
// prettier-ignore
const CONSONANTS = {
  क: "k", ख: "kh", ग: "g", घ: "gh", ङ: "n", च: "ch", छ: "chh", ज: "j", झ: "jh", ञ: "n", ट: "t", ठ: "th", ड: "d",
  ढ: "dh", ण: "n", त: "t", थ: "th", द: "d", ध: "dh", न: "n", प: "p", फ: "ph", ब: "b", भ: "bh", म: "m", य: "y",
  र: "r", ल: "l", ळ: "l", व: "v", श: "sh", ष: "sh", स: "s", ह: "h",
};
/** With a dot below. @type {Record<string, string>} */
const DOTTED = { क: "q", ख: "kh", ग: "g", ज: "z", ड: "d", ढ: "dh", फ: "f" };
/** @type {Record<string, string>} */
// prettier-ignore
const VOWELS = {
  अ: "a", आ: "aa", इ: "i", ई: "ee", उ: "u", ऊ: "oo", ऋ: "ri", ए: "e", ऐ: "ai", ऑ: "o", ऍ: "e", ओ: "o", औ: "au",
};
/** @type {Record<string, string>} */
// prettier-ignore
const SIGNS = {
  "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u", "ृ": "ri", "ॅ": "e", "े": "e", "ै": "ai", "ॉ": "o", "ो": "o", "ौ": "au",
};
const NO_VOWEL = "्";
const DOT = "़";

/** @param {string} word one word in Devanagari, NFD */
function spell(word) {
  const known = KNOWN.get(word);
  if (known) return known;
  /** Each part is a consonant with the vowel after it. "?" is the unwritten "a", which is often silent. @type {{ c: string, v: string, n: string }[]} */
  const parts = [];
  const letters = [...word];
  for (let i = 0; i < letters.length; i++) {
    const letter = /** @type {string} */ (letters[i]);
    const last = parts.at(-1);
    if (CONSONANTS[letter]) {
      const dotted = letters[i + 1] === DOT;
      if (dotted) i++;
      parts.push({ c: (dotted && DOTTED[letter]) || CONSONANTS[letter], v: "?", n: "" });
    } else if (VOWELS[letter]) parts.push({ c: "", v: VOWELS[letter], n: "" });
    else if (SIGNS[letter] && last) last.v = SIGNS[letter];
    else if (letter === NO_VOWEL && last) last.v = "";
    else if ((letter === "ं" || letter === "ँ") && last) last.n = "n";
    else if (letter === "ः" && last) last.n = "h";
  }
  const sounds = (/** @type {number} */ i) => Boolean(parts[i]?.v);
  for (let i = parts.length - 1; i > 0; i--) {
    const part = /** @type {(typeof parts)[number]} */ (parts[i]);
    if (part.v !== "?" || part.n) continue;
    // Silent at the end of a word, and between two parts that are spoken: "badal", but "badlo".
    if (i === parts.length - 1 ? parts[i - 1]?.v !== "" : sounds(i - 1) && sounds(i + 1)) part.v = "";
  }
  return parts
    .map(({ c, v, n }, i) => {
      const nasal = n === "n" && /^[pbm]/.test(parts[i + 1]?.c ?? "") ? "m" : n;
      return c + (v === "?" ? "a" : v) + nasal;
    })
    .join("");
}

const DEVANAGARI = /\p{Script=Devanagari}/u;
/** @param {string} text */
export function toRoman(text) {
  if (!DEVANAGARI.test(text)) return text;
  return text
    .normalize("NFD")
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .replace(/\s*[।॥]/g, ".")
    .replace(/[\u0900-\u0963\u0970-\u097f]+/g, spell)
    .normalize("NFC");
}

/** @type {Record<string, number>} */
// prettier-ignore
const UNITS = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15,
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, chhah: 6, saat: 7, sat: 7,
  aath: 8, ath: 8, nau: 9, das: 10, barah: 12, pandrah: 15, dedh: 1.5, dhai: 2.5, adhai: 2.5,
};
/** @type {Record<string, number>} */
// prettier-ignore
const TENS = {
  ten: 10, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, das: 10, bees: 20,
  tees: 30, chalis: 40, chaalis: 40, pachas: 50, pachaas: 50, saath: 60, sattar: 70, assi: 80, nabbe: 90,
};
const HUNDRED = "(?:hundred|sau|so(?= rup))";
const THOUSAND = "(?:thousand|hazaar|hazar|hajar)";
const UNIT = `(?:(?:saadhe|sadhe) )?(?:${Object.keys(UNITS).join("|")}|\\d{1,2})`;
const AMOUNT = new RegExp(
  String.raw`\b(?:(${UNIT}) ${THOUSAND}(?: (?:and )?(${UNIT}) ${HUNDRED})?|(${UNIT}) ${HUNDRED})(?: (?:and )?(${Object.keys(TENS).join("|")}))?\b`,
  "gi",
);
const unit = (/** @type {string | undefined} */ said) => {
  if (!said) return 0;
  const [first = "", second] = said.toLowerCase().split(" ");
  const word = second ?? first;
  return (UNITS[word] ?? Number(word)) + (second ? 0.5 : 0);
};
/**
 * "Teen sau pachas" and "three hundred and fifty" as 350, so that a spoken price limit is read like a typed one. Only
 * hundreds and thousands: "do" alone also means "give". @param {string} text
 */
export const amountsInDigits = (text) =>
  text.replace(AMOUNT, (_, thousands, extra, hundreds, tens) =>
    String(unit(thousands) * 1000 + unit(extra ?? hundreds) * 100 + (TENS[tens?.toLowerCase()] ?? 0)),
  );

/** A message or transcript in one script, with amounts in digits. @param {string} text */
export const readable = (text) => amountsInDigits(toRoman(text));
