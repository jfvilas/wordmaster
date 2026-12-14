import { WORD_LENGTH } from '../common/WordmasterTypes'
import { normalizeWord } from '../common/Engine'
import { isPluralOfEntry } from './WordList'

/*
    Wiktionary → Wordmaster's second list: VALID GUESSES ONLY (the user's decision, 2026-12-13). The daily word keeps
    coming from RLA-ES's solutions; Wiktionary only widens what a player may type (pesto, biota, pibes…).

    The input is the Spanish Wiktionary as wiktextract extracts it (kaikki.org/eswiktionary, one JSON object per
    line). Kept: the Spanish entries (lang_code 'es') that are not a proper noun, an abbreviation, an affix, a symbol
    or a phrase, written in lowercase; the entry's word and every form it lists (plurals, feminines).
    ⛔ No verb conjugations (the user, 2026-12-13: «no valen»): of a verb only its infinitive (the lemma) is kept; a
    page that is a conjugated form of a verb, a participle and the forms a verb lists (its conjugation) are left out.
    A form is kept as written (lowercase, with its accents: the RAE link, D15) when it has 5 letters once normalized;
    two forms that normalize to the same word keep the first one seen. The words already given by RLA-ES are left
    out: they are in its lists, with its own marks.

    The list is the forms as written, one per line, sorted by their normalized word: the importer normalizes them
    again, as it does with any list (parseWordList).
*/

// The parts of speech that are not common words: what a player could type but should not be told is Spanish.
// A participle is a verb form too.
const EXCLUDED_POS = new Set(['name', 'abbrev', 'phrase', 'proverb', 'prefix', 'suffix', 'infix', 'interfix', 'affix',
    'symbol', 'character', 'punct', 'unknown', 'participle'])
const VERB_POS = 'verb'
const FORM_OF_TAG = 'form-of'

const fieldOf = (value: unknown, key: string): unknown =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined

const textOf = (value: unknown, key: string): string | undefined => {
    const field = fieldOf(value, key)
    return typeof field === 'string' ? field : undefined
}

// One line of the extraction, parsed; a line that is no JSON is nothing.
const entryOf = (line: string): unknown => {
    try {
        return JSON.parse(line)
    }
    catch {
        return undefined
    }
}

const hasFormOfTag =(value: unknown): boolean => {
    const tags = fieldOf(value, 'tags')
    return Array.isArray(tags) && tags.includes(FORM_OF_TAG)
}

// A page that is a form of another word (a plural, a conjugation): tagged so itself, or in any of its senses.
const isFormOf = (entry: unknown): boolean => {
    const senses = fieldOf(entry, 'senses')
    return hasFormOfTag(entry) || (Array.isArray(senses) && senses.some(hasFormOfTag))
}

// The words of one line of the extraction: its own and those of its forms. None when the line is not kept.
export const wordsOfEntry = (line: string): string[] => {
    let entry: unknown
    try {
        entry = JSON.parse(line)
    }
    catch {
        return []
    }
    if (textOf(entry, 'lang_code') !== 'es') return []
    const pos = textOf(entry, 'pos') ?? 'unknown'
    if (EXCLUDED_POS.has(pos)) return []
    const word = textOf(entry, 'word')
    if (!word || word !== word.toLowerCase()) return []
    if (pos === VERB_POS) return isFormOf(entry) ? [] : [word]
    const forms = fieldOf(entry, 'forms')
    const formWords = Array.isArray(forms) ? forms.map(f => textOf(f, 'form')).filter((f): f is string => !!f && f === f.toLowerCase()) : []
    return [word, ...formWords]
}

// A Spanish page that is a conjugated form of a verb, or a participle: its word as written (lowercase, NFC).
const verbFormOfEntry = (line: string): string | undefined => {
    const entry = entryOf(line)
    if (textOf(entry, 'lang_code') !== 'es') return undefined
    const pos = textOf(entry, 'pos')
    if (!(pos === 'participle' || (pos === VERB_POS && isFormOf(entry)))) return undefined
    const word = (textOf(entry, 'word') ?? '').toLowerCase().normalize('NFC')
    return word || undefined
}

/*
    The words that are only ever a verb form: a page of a conjugated form or a participle, and no other page of a
    kept word (a noun, an adjective, an infinitive…) nor a form one lists. For RLA-ES's loose entries (WordList.ts).
    Words as written, accents included: the form desdé does not take desde away.
*/
export const verbFormsOnly = (lines: Iterable<string>): Set<string> => {
    const verbForms = new Set<string>()
    const others = new Set<string>()
    for (const line of lines) {
        const verbForm = verbFormOfEntry(line)
        if (verbForm) verbForms.add(verbForm)
        for (const form of wordsOfEntry(line)) others.add(form.toLowerCase().normalize('NFC'))
    }
    return new Set([...verbForms].filter(word => !others.has(word)))
}

/*
    The words a solution may be, as Wiktionary classes them (the user, 2026-12-14: «básate en Wiktionary», no rules
    of our own): a page titled as a lemma — Sustantivo…, Adjetivo…, Adverbio…, Verbo… (an infinitive), Preposición,
    Conjunción, Pronombre; not a proper noun nor a pronominal verb (darse) — and no page that says it is the plural
    of another word («Forma del plural de…»). Rules of 2026-12-14 (the user: «sí, arréglalo así»):
    - A gender form or a verb form of another word («Forma adjetiva», «Forma sustantiva», «Forma verbal») only when
      one of its lemma pages has a sense of everyday use in Spain (hasPlainSense): línea, clara, orina, vuelo, acabe
      are; vieja (America), entro (an outdated preposition), huele (Chiloé), demos (rare) are not.
    - A noun or adjective only (no other lemma page) that is the plural of an entry of RLA-ES (stems:
      isPluralOfEntry) is not one, though Wiktionary gives it a page (fajas, taxis, soles); antes (an adverb) and
      ellos (a pronoun) are.
    Words as written, lowercase, accents included.
*/
const LEMMA_TITLE = /^(Sustantivo|Adjetivo|Adverbio|Verbo|Preposición|Conjunción|Pronombre)/
const PROPER_TITLE = /propio/
const PLURAL_GLOSS = /^Forma del (femenino )?plural de/
const FORM_TITLE = /^Forma (adjetiv|sustantiv|verbal)/
const PRONOMINAL_TITLE = /pronominal/
const NOMINAL_TITLE = /^(Sustantivo|Adjetivo)/

/*
    A sense of everyday use in Spain: no tag of age or register restricts it (obsolete, rare, slang…), nor a region
    other than Spain (wiktextract writes places capitalized: Chile, Puerto-Rico, America, Chiloé). formal, noun or
    Spain do not restrict it (orina, paria, china).
*/
const RESTRICTING_TAGS = new Set(['obsolete', 'outdated', 'archaic', 'dated', 'rare', 'derogatory', 'slang', 'vulgar'])
const isRestricting = (tag: unknown): boolean =>
    typeof tag === 'string' && (RESTRICTING_TAGS.has(tag) || (tag !== 'Spain' && /^\p{Lu}/u.test(tag)))
const hasPlainSense = (entry: unknown): boolean => {
    const senses = fieldOf(entry, 'senses')
    return Array.isArray(senses) && senses.some(sense => {
        const tags = fieldOf(sense, 'tags')
        return !Array.isArray(tags) || !tags.some(isRestricting)
    })
}

const glossesOf = (entry: unknown): string[] => {
    const senses = fieldOf(entry, 'senses')
    if (!Array.isArray(senses)) return []
    return senses.flatMap(sense => {
        const glosses = fieldOf(sense, 'glosses')
        return Array.isArray(glosses) && typeof glosses[0] === 'string' ? [glosses[0]] : []
    })
}

export const solutionLemmas = (lines: Iterable<string>, stems: Set<string> = new Set()): Set<string> => {
    const lemmas = new Set<string>()
    const plainLemmas = new Set<string>()
    const otherLemmas = new Set<string>()
    const plurals = new Set<string>()
    const forms = new Set<string>()
    for (const line of lines) {
        const entry = entryOf(line)
        if (textOf(entry, 'lang_code') !== 'es') continue
        const word = (textOf(entry, 'word') ?? '').normalize('NFC')
        if (!word || word !== word.toLowerCase()) continue
        const title = textOf(entry, 'pos_title') ?? ''
        if (glossesOf(entry).some(gloss => PLURAL_GLOSS.test(gloss))) plurals.add(word)
        if (FORM_TITLE.test(title)) forms.add(word)
        if (LEMMA_TITLE.test(title) && !PROPER_TITLE.test(title) && !PRONOMINAL_TITLE.test(title)) {
            lemmas.add(word)
            if (hasPlainSense(entry)) plainLemmas.add(word)
            if (!NOMINAL_TITLE.test(title)) otherLemmas.add(word)
        }
    }
    return new Set([...lemmas].filter(word =>
        !plurals.has(word) &&
        (!forms.has(word) || plainLemmas.has(word)) &&
        (otherLemmas.has(word) || !isPluralOfEntry(word, stems))))
}

export const buildWiktionaryGuesses = (lines: Iterable<string>, known: Set<string>): string[] => {
    const guesses = new Map<string, string>()
    for (const line of lines) {
        for (const form of wordsOfEntry(line)) {
            const word = normalizeWord(form)
            if (word && word.length === WORD_LENGTH && !known.has(word) && !guesses.has(word)) guesses.set(word, form.toLowerCase().normalize('NFC'))
        }
    }
    return [...guesses.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, display]) => display)
}
