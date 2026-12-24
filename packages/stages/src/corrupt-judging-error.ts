import { CorruptJournalError } from '@zukhruf/journal';

// A damaged line in the journal of a judging. A run starts again without its
// journal, but the replies here were paid for, so the line names the remedy
// that keeps them. The replies below a judging's first line are read as those
// of the judge that it names, so without it they have none or the wrong one.
export class CorruptJudgingError extends CorruptJournalError {
  constructor(refusal: CorruptJournalError) {
    super(refusal.path, refusal.line, { cause: refusal });
    this.message = `${refusal.message}; repair or delete that line, never the file, which holds paid replies; a line that starts a judging, such as line 1, can only be repaired`;
  }
}
