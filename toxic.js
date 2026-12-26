// EBEX talks back only when a message is nothing but abuse. A sentence that merely
// contains one of these words ("anjing saya sakit") is a normal question.
const INSULTS = ['anjing', 'kontol', 'memek', 'tolol', 'bangsat', 'sialan', 'tonjok', 'hajar'];
// Words that only point the insult at someone or add emphasis.
const FILLERS = ['lu', 'lo', 'elu', 'kamu', 'kau', 'ebex', 'bot', 'gw', 'gua', 'gue', 'si', 'dasar',
    'banget', 'emang', 'sih', 'deh', 'ah', 'woy', 'mau'];

export function isInsult(text) {
    const words = String(text).toLowerCase().match(/\p{L}+/gu) || [];
    return words.some((word) => INSULTS.includes(word))
        && words.every((word) => INSULTS.includes(word) || FILLERS.includes(word));
}
