import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** What is named, the name, and what is wrong with it. */
export type DeclaredName =
  | { readonly of: 'dataset'; readonly name: string }
  | { readonly of: 'repo'; readonly dataset: string; readonly name: string }
  | { readonly of: 'split' | 'subset'; readonly fault: 'blank' }
  | {
      readonly of: 'split';
      readonly fault: 'form' | 'reserved';
      readonly name: string;
    }
  | { readonly of: 'subset'; readonly fault: 'form'; readonly name: string }
  | {
      readonly of: 'feature';
      readonly fault: 'form' | 'unstorable' | 'taken';
      readonly owner: string;
      readonly name: string;
    };

const splitFaults = {
  form: "is not a Hugging Face split name: letters, digits and '_', joined by '.'.",
  reserved: 'has the name that Hugging Face keeps for all splits together.',
};

function describe(declared: DeclaredName): string {
  switch (declared.of) {
    case 'dataset':
      return `A dataset has the name ${JSON.stringify(declared.name)}: the name is a folder, so it is not . or .. and has only letters, digits, dots, _ and -`;
    case 'repo':
      return `Dataset ${declared.dataset} has the repo ${declared.name}; a Hugging Face repo is owner/name.`;
    case 'split':
      return declared.fault === 'blank'
        ? 'A split needs a name.'
        : `Split ${declared.name} ${splitFaults[declared.fault]}`;
    case 'subset':
      return declared.fault === 'blank'
        ? 'A subset needs a name.'
        : `Subset ${declared.name} is not a Hugging Face config name: letters, digits, '-' and '_' only.`;
    case 'feature':
      return `${declared.owner} has the feature ${describeFeature(declared)}`;
  }
}

function describeFeature({
  fault,
  name,
}: Extract<DeclaredName, { of: 'feature' }>): string {
  switch (fault) {
    case 'form':
      return `${JSON.stringify(name)}; a feature name is letters, digits and '_', and starts with no digit.`;
    case 'unstorable':
      return `${name}, a name that the object of a row cannot hold.`;
    case 'taken':
      return `${name}, but a build gives the column ${name.toLowerCase()} its own meaning.`;
  }
}

/** A name has a form that its place refuses, or is taken: write another name. */
export class DeclaredNameError extends InvalidDeclaration {
  override readonly name = 'DeclaredNameError';
  static {
    errors.brandOperational(this, 'DeclaredNameError');
  }

  /** The `owner` of a feature is the declaration that has it, such as `Subset search`. */
  constructor(declared: DeclaredName) {
    super(describe(declared));
  }
}
