// micromark-extension-llm-math 3.1.0（Titus Wormer）。T3 Code 64fe9a63 の変更を含む。MIT の記載は LICENSE。
/**
 * @import {Construct, Event, Previous, State, Token, TokenizeContext, Tokenizer} from 'micromark-util-types'
 */

import {ok as assert} from 'devlop'
import {markdownLineEnding} from 'micromark-util-character'
import {codes, types} from 'micromark-util-symbol'
import {mathText} from './math-text.js'

// Failed scans are local to a text tokenizer and delimiter, never shared across documents.
/** @type {WeakMap<Array<Event>, Record<number, number>>} */
const failedUntil = new WeakMap()
/** @type {WeakMap<Array<Event>, Record<number, number>>} */
const singleLineFailedUntil = new WeakMap()

/** @type {Construct} */
export const mathTexText = {
  tokenize: tokenizeMathText,
  resolve: mathText().resolve,
  previous,
  name: 'mathTexText'
}

/**
 * @this {TokenizeContext}
 * @type {Tokenizer}
 */
function tokenizeMathText(effects, ok, nok) {
  const self = this
  const failures = self.mathSingleLine ? singleLineFailedUntil : failedUntil
  /** @type {Token} */
  let token
  /** @type {number} */
  let openSequenceCode
  let substantive = false

  return start

  /**
   * Start of math (text).
   *
   * ```markdown
   * > | \(a\)
   *     ^
   * > | \\(a\)
   *      ^
   * ```
   *
   * @type {State}
   */
  function start(code) {
    assert(code === codes.backslash, 'expected `\\`')
    assert(previous.call(self, self.previous), 'expected correct previous')
    effects.enter('mathText')
    effects.enter('mathTextSequence')
    effects.consume(code)
    return sequenceOpen
  }

  /**
   * In opening sequence.
   *
   * ```markdown
   * > | \(a\)
   *      ^
   * > | \[a\]
   *      ^
   * ```
   *
   * @type {State}
   */
  function sequenceOpen(code) {
    if (code !== codes.leftParenthesis && code !== codes.leftSquareBracket) {
      return nok(code)
    }

    if ((failures.get(self.events)?.[code] || 0) > self.now().offset) return nok(code)

    openSequenceCode = code
    effects.consume(code)
    effects.exit('mathTextSequence')
    return between
  }

  /**
   * Between something and something else.
   *
   * ```markdown
   * > | \(a\)
   *       ^^^
   * ```
   *
   * @type {State}
   */
  function between(code) {
    if (code === codes.eof || code === codes.graveAccent || (self.mathSingleLine && markdownLineEnding(code))) {
      return unmatched(code)
    }

    if (code === codes.backslash) {
      token = effects.enter('mathTextSequence')
      effects.consume(code)
      return sequenceClose
    }

    // Tabs don’t work, and virtual spaces don’t make sense.
    if (code === codes.space) {
      effects.enter('space')
      effects.consume(code)
      effects.exit('space')
      return between
    }

    if (markdownLineEnding(code)) {
      effects.enter(types.lineEnding)
      effects.consume(code)
      effects.exit(types.lineEnding)
      return between
    }

    // Data.
    effects.enter('mathTextData')
    return data(code)
  }

  /**
   * In data.
   *
   * ```markdown
   * > | \(a\)
   *       ^
   * ```
   *
   * @type {State}
   */
  function data(code) {
    if (code === codes.graveAccent) return unmatched(code)
    if (code !== codes.backslash && code !== codes.eof && code !== codes.space && code !== codes.comma && !markdownLineEnding(code) && !(code >= codes.digit0 && code <= codes.digit9)) substantive = true
    if (
      code === codes.eof ||
      code === codes.space ||
      code === codes.backslash ||
      markdownLineEnding(code)
    ) {
      effects.exit('mathTextData')
      return between(code)
    }

    effects.consume(code)
    return data
  }

  function unmatched(code) {
    const ends = failures.get(self.events) || {}
    ends[openSequenceCode] = self.now().offset
    failures.set(self.events, ends)
    return nok(code)
  }

  /**
   * In closing sequence.
   *
   * ```markdown
   * > | \(a\)
   *         ^
   * ```
   *
   * @type {State}
   */
  function sequenceClose(code) {
    // Done!
    const closeSequenceCode =
      openSequenceCode === codes.leftParenthesis
        ? codes.rightParenthesis
        : codes.rightSquareBracket
    if (code === closeSequenceCode) {
      if (openSequenceCode === codes.leftSquareBracket && !substantive) return nok(code)
      effects.consume(code)
      effects.exit('mathTextSequence')
      effects.exit('mathText')
      return ok(code)
    }

    // Escape
    if (code === codes.backslash) {
      effects.consume(code)
      token.type = 'mathTextData'
      return data
    }

    // More or less accents: mark as data.
    token.type = 'mathTextData'
    return data(code)
  }
}

/**
 * @this {TokenizeContext}
 * @type {Previous}
 */
function previous(code) {
  // If there is a previous code, there will always be a tail.
  return (
    code !== codes.backslash ||
    this.events[this.events.length - 1][1].type === types.characterEscape
  )
}
