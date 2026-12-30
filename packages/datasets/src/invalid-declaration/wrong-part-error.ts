import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

const newToolCalls = 'write new ToolCalls({ into, name, description, sql }).';

const sentences = {
  subset: (name: string) =>
    `Subset ${name} has a corpus that is not a Corpus: write new Corpus({ view }).`,
  'linked groups': (name: string) =>
    `The linked groups ${name} have a value in from that is not a View: write new View({ into, name, description, columns, sql }), and give the view groups of other linked groups.`,
  'conversation groups': (name: string) =>
    `The groups ${name} have calls that are not ToolCalls: ${newToolCalls}`,
  'tool call queries': (name: string) =>
    `The queries ${name} have calls that are not ToolCalls: ${newToolCalls}`,
};

/** A part of a declaration is of another class than its place takes: write one of the class that the message names. */
export class WrongPartError extends InvalidDeclaration {
  override readonly name = 'WrongPartError';
  static {
    errors.brandOperational(this, 'WrongPartError');
  }

  /** `owner` is the kind of declaration that has the part, and `name` is its name. */
  constructor(
    owner:
      'subset' | 'linked groups' | 'conversation groups' | 'tool call queries',
    name: string,
  ) {
    super(sentences[owner](name));
  }
}
