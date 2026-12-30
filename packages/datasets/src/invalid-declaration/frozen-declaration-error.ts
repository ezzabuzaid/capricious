import type { FeatureType } from '../declaration/features.ts';
import { errors } from '../error-scope.ts';
import { InvalidDeclaration } from './invalid-declaration.ts';

/** What a declaration has another way than a frozen release. */
export type FrozenChange =
  | { readonly of: 'subset'; readonly subset: string }
  | {
      readonly of: 'answers';
      readonly subset: string;
      readonly frozen: 'with answers' | 'without answers';
    }
  | {
      readonly of: 'query feature' | 'corpus feature';
      readonly subset: string;
      readonly frozen: { readonly name: string; readonly type: FeatureType };
      readonly declared: { readonly name: string; readonly type: FeatureType };
    };

function describe(change: FrozenChange): string {
  const { subset } = change;
  switch (change.of) {
    case 'subset':
      return `it has the subset ${subset}, which is not declared any more. A frozen subset stays declared under its name; another shape is another dataset with its own repo.`;
    case 'answers':
      return change.frozen === 'with answers'
        ? `its subset ${subset} is frozen with answers, and the declaration has no qrels.`
        : `its subset ${subset} is frozen without answers, and the declaration has qrels.`;
    case 'query feature':
    case 'corpus feature': {
      const { frozen, declared } = change;
      const owner =
        change.of === 'query feature'
          ? `its subset ${subset}`
          : `the corpus of its subset ${subset}`;
      const spelled =
        declared.name === frozen.name ? '' : `, spelled ${declared.name}`;
      return `${owner} has the feature ${frozen.name} as ${frozen.type}, and the declaration has it as ${declared.type}${spelled}.`;
    }
  }
}

/** A frozen release rules the declaration out: restore what the release has. */
export class FrozenDeclarationError extends InvalidDeclaration {
  override readonly name = 'FrozenDeclarationError';
  static {
    errors.brandOperational(this, 'FrozenDeclarationError');
  }

  constructor({
    dataset,
    release,
    changes,
  }: {
    readonly dataset: string;
    readonly release: string;
    readonly changes: readonly FrozenChange[];
  }) {
    super(
      [
        `Dataset ${dataset} does not agree with its frozen release ${release}:`,
        ...changes.map((change) => `  - ${describe(change)}`),
      ].join('\n'),
    );
  }
}
