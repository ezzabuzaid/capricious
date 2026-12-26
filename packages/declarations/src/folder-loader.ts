// The loader of a folder of declared files, for a package that declares things
// of its own in folders. The parts about evaluations stay inside.
export {
  type DeclaredFile,
  type Imported,
  declaredFiles,
  importDeclared,
} from './declared-files.ts';
export { DeclarationError } from './errors.ts';
