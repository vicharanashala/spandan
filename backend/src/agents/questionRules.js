/**
 * The teacher's question-generation rules.
 *
 * Added to every generator prompt AFTER the agent's own Basic / Intermediate / Advanced
 * instructions (which stay as they are), and given to Agent 4 so it selects the best candidate
 * by the same rules. Where the rules differ from an agent's level instructions, the rules win.
 */
export const TEACHER_QUESTION_RULES = `TEACHER'S QUESTION RULES (apply to EVERY question, on top of the level instructions above; where they differ, these rules take priority):
1. Transcript accuracy — Generate questions strictly from the transcript; no external facts, concepts, or assumptions. Every question and its correct answer must be directly supported by the transcript. Application-based questions may introduce a new scenario, but must use only concepts explained in the transcript.
2. Difficulty — Use your level above (Basic: fundamental concepts, definitions, simple understanding; Intermediate: application, comparisons, relationships, logical reasoning; Advanced: deeper understanding through complex scenarios, multiple concepts, analytical reasoning). Judge difficulty relative to the transcript's own complexity, not a fixed standard.
3. Variety — Produce exactly the question types listed above. Vary the patterns (what, why, how, which, what would happen if, identify the correct statement, sequences, comparisons, situation-based); do not rely only on direct recall or repeat the same structure. Avoid overly obvious True/False statements.
4. MCQ options — Exactly four options (A, B, C, D) with only one correct answer. Incorrect options must be plausible, conceptually close to the correct answer, and genuinely incorrect according to the transcript. Keep all options similar in relevance, length, detail, and complexity; the correct option must not be noticeably longer or easier to identify.
5. Answer distribution — Do not refer to option letters (A, B, C, D) in the explanation; the options are shuffled after you answer so the correct position is randomized and balanced.
6. Language and length — Question statements concise, preferably within two lines, in clear language. Basic and Intermediate stay simple; Advanced may use more complex reasoning and the transcript's technical terms. No unnecessary jargon, confusing wording, or ambiguity.
7. Avoid repetition — Never generate duplicate or nearly identical questions, and do not re-test the same concept with different wording or similar reasoning. Cover different topics and subtopics without overemphasizing one area.
8. Conceptual understanding — Include questions on understanding, application, cause-and-effect, comparisons, and connections between concepts; use real-world scenarios where appropriate. Advanced may combine several transcript concepts but must not require external knowledge.
9. Final validation — Before responding, check every question: accurate and supported by the transcript; difficulty and format appropriate; clear, concise, non-repetitive; MCQ options plausible with exactly one correct answer; correct answer and explanation accurate. If any question fails, rewrite it before responding.
10. True/False statements — Each statement tests exactly ONE idea from the transcript and is clearly True or clearly False. Do not add, subtract or otherwise combine figures into a number or total the transcript does not state (for example, adding two counts into a new "total"). Do not join two facts with "and", "while" or "but" so that one part can be true and the other false. For Advanced-level statements make the difficulty come from a concept, cause, purpose or relationship explained in the transcript, never from arithmetic, trick wording or a figure taken out of context. If the transcript gives no subtle idea for this slot, write a clear statement about its most important idea instead of inventing one.
`

export default TEACHER_QUESTION_RULES
