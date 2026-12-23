import assert from "node:assert/strict"
import test from "node:test"
import { REVIEW_TEXT_LINE_LIMIT, REVIEW_TEXT_WORD_LIMIT, reviewLineCount, reviewTextNeedsCollapse, reviewWordCount } from "../../shared/review-text.js"

test("short review text stays below the collapse threshold", () => {
  assert.equal(REVIEW_TEXT_WORD_LIMIT, 40)
  assert.equal(REVIEW_TEXT_LINE_LIMIT, 6)
  assert.equal(reviewWordCount("Short post for the newsletter."), 5)
  assert.equal(reviewTextNeedsCollapse("Short post for the newsletter."), false)
  assert.equal(reviewTextNeedsCollapse(""), false)
  assert.equal(reviewTextNeedsCollapse("   "), false)
})

test("review text collapses after forty words or six stored lines", () => {
  const words = Array.from({ length: 41 }, (_, index) => `word${index + 1}`).join(" ")
  assert.equal(reviewWordCount(words), 41)
  assert.equal(reviewTextNeedsCollapse(words), true)
  assert.equal(reviewTextNeedsCollapse(Array.from({ length: 40 }, (_, index) => `word${index + 1}`).join(" ")), false)
  const lines = Array.from({ length: 7 }, (_, index) => `Line ${index + 1}`).join("\n")
  assert.equal(reviewLineCount(lines), 7)
  assert.equal(reviewTextNeedsCollapse(lines), true)
  assert.equal(reviewTextNeedsCollapse("One\nTwo\nThree\nFour\nFive\nSix"), false)
})
