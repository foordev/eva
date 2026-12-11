# The Darija test set

Twenty sentences to measure a recogniser on his voice, on his laptop, without him
installing anything. He reads them as voice notes; the clips come back here; both
candidate models run on the same audio and the error rate is recorded in
[VERIFICATION.md](../VERIFICATION.md).

**Why a fixed set.** "It seemed fine" is not a measurement. Twenty sentences
chosen for what breaks recognisers, read once, give a number that can be compared
against a different model, a different microphone or a later version of the same
model, and it can be re-run in ten minutes.

**How he records.** One sentence per voice note, at a normal speaking pace, no
number read aloud before the sentence (that would land in the transcript and
count as an error that is the script's fault, not the model's). No need for a
quiet room: his usual room is the point.

**What each sentence is for.** The list is built so that a failure is
interpretable: numbers and clock words, a name, the French loanwords Darija uses
every day, a date, a two-step command, a question rather than an order, a
negation, and one self-correction.

**How it is scored.** Word error rate per sentence against the reference text
below, after normalising both sides (strip diacritics and punctuation, unify the
alef and hamza forms, collapse whitespace). Numbers, times and dates are scored
strictly: a wrong digit is an error even if the words around it are right,
because a wrong time is the failure that matters. Reported as: mean WER, worst
three sentences, and the count of number or date errors out of the six sentences
that carry one.

Latin is written in arabizi, the way Darija is written in a message: `3` for ع,
`7` for ح, `9` for ق, `kh`, `gh`, `sh`, `ch`, `ou`, `é`.

---

## The twenty

1. **فكّرني غدا مع الثمنية و نص ديال الصباح**
   fakkerni ghedda m3a t-tmnya w nuss dyal s-sbah
   A reminder at a half-hour clock time, spoken as a word rather than digits, plus a relative day.

2. **حل ليا الدوسييه ديال التنزيلات و وريني آخر ملف**
   hell liya d-dossier dyal t-tanziilat w werrini akher milf
   A two-step command, a French loanword for folder, and a folder name Darija speakers actually use.

3. **صيفط ميساج ل ياسين و قول ليه راني غادي نتأخر**
   sift message l Yassine w gul lih rani ghadi net2ekher
   A proper name, a French loanword, and reported speech nested inside a command.

4. **دير الصوت على خمسة و ستين**
   dir s-sawt 3la khamsa w settin
   A two-digit number spoken in words, with the Darija "w" between tens and units.

5. **واش عندي شي حاجة نهار الجمعة تسعود أكتوبر؟**
   wash 3ndi shi haja nhar j-jem3a ts3ud oktobr?
   A weekday plus a date, a month borrowed from French, and a yes/no question.

6. **شحال من ملف كاين ف هاد الدوسييه؟**
   shhal men milf kayn f had d-dossier?
   A counting question, "shhal men", and a French loanword.

7. **ماتنساش تسجل هادشي ف الميموري**
   matensash tsjjel hadshi f memory
   A negated imperative, which recognisers often collapse into the positive, plus an English loanword.

8. **قارن ليا بين الملف ديال ياسين و ديال سعاد**
   qaren liya bin l-milf dyal Yassine w dyal Souad
   Two proper names in one sentence, and a comparison verb.

9. **من الثلاثة حتى الخمسة ديال العشية أنا مشغول**
   men t-tlata hta l-khamsa dyal l-3shiya ana mashghul
   A time range with both ends as clock words, qualified by "afternoon".

10. **شحال صرفت أنا هاد السيمانة على الماكلة؟**
    shhal sraft ana had s-semana 3la l-makla?
    A spending question, a French loanword for week, and an explicit pronoun.

11. **حل ليا الطيرمنال و دير لس**
    hell liya terminal w dir ls
    A two-step command with an English command word inside a Darija sentence.

12. **شحال من دقيقة من هنا حتى ل المعاريف؟**
    shhal men dqiqa men hna hta l l-Maarif?
    A place name, a duration question, and a chain of prepositions that tends to merge.

13. **لا لا، ماشي هادا، الملف الآخر**
    la la, mashi hada, l-milf l-akher
    A self-correction with a repeated negation and a demonstrative: where transcripts usually go wrong.

14. **نهار الثلاثاء ف السبعة ديال الليل عيّط ل الدكتر**
    nhar t-tlat f seb3a dyal lil 3ayyet l d-doktor
    A weekday, an evening clock time, and a French loanword for doctor.

15. **شحال الثمن ديال هاد الطوموبيل؟**
    shhal t-taman dyal had t-tomobil?
    A price question with a French loanword for car.

16. **حل ليا الملف رقم ثلاثة و عشرين**
    hell liya l-milf raqm tlata w 3ashrin
    A number attached to a file, with "raqm" as a noun before it.

17. **أه، شوف، قول ليا واش هادشي خدام**
    ah, shuf, gul liya wash hadshi khddam
    Fillers and a hedge before a real question: does the model drop the noise and keep the question?

18. **سجل هاد الملاحظة و صيفطها ليا ف الإيميل**
    sjjel had l-mulahada w siftha liya f l-email
    A two-step command with a pronoun object glued to the verb, plus a loanword.

19. **فكّرني نعيّط ل خالي مع التسعة ديال الليل**
    fakkerni n3ayyet l khali m3a t-tes3a dyal lil
    A reminder with a kinship name and a night clock time.

20. **واش ياسين جاوب على الميساج ديالي؟**
    wash Yassine jawb 3la l-message dyali?
    A yes/no question about a person's reply, with a name, a loanword and an attached possessive.

---

Sentences carrying a number, time or date: 1, 4, 5, 9, 14, 16, 19. Six of those are the
strict-scoring set for "a wrong digit is an error".
