import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import test from 'node:test';

import { SQLiteDestination, View } from '@eltjs/elt-sqlite';

import {
  DeclaredValueError,
  GroupRoles,
  InvalidDeclaration,
} from '../index.ts';

function groupRoles(options: { salt: string; devShare: number }) {
  const groups = new View({
    into: new SQLiteDestination({ path: ':memory:' }),
    name: 'query_groups',
    description: 'The group of each query.',
    columns: { query_id: 'The query.', group_key: 'Its group.' },
    sql: "SELECT 'q1' AS query_id, 'g1' AS group_key",
  });
  return new GroupRoles({ ...options, groups });
}

function groupNames(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

function expectedRole(salt: string, group: string, devShare: number) {
  const first = hash('sha256', `${salt}:${group}`, 'buffer').readUInt8(0);
  return first < devShare * 256 ? 'dev' : 'test';
}

test('one group has one role, however often and from whichever declaration it is asked', () => {
  const options = { salt: 'roles-test', devShare: 0.5 };
  const roles = groupRoles(options);
  const again = groupRoles(options);

  const groupsOfManyRoles = groupNames('session', 40).filter(
    (group) =>
      new Set([
        roles.assignRole(group),
        roles.assignRole(group),
        again.assignRole(group),
      ]).size !== 1,
  );

  assert.deepEqual(groupsOfManyRoles, []);
});

test('a role is dev when the first sha256 byte of salt:group is below the dev share of 256, else test', () => {
  const salt = 'help-desk-faq';
  const devShare = 0.3;
  const groups = groupNames('group', 30);
  const roles = groupRoles({ salt, devShare });

  const given = groups.map((group) => roles.assignRole(group));

  assert.deepEqual(
    given,
    groups.map((group) => expectedRole(salt, group, devShare)),
  );
  assert.deepEqual(new Set(given), new Set(['dev', 'test']));
});

test('a new group never changes the role of an old one', () => {
  const roles = groupRoles({ salt: 'roles-test', devShare: 0.5 });
  const old = groupNames('group', 20);
  const before = old.map((group) => roles.assignRole(group));

  const after = [...groupNames('new-group', 20), ...old].map((group) =>
    roles.assignRole(group),
  );

  assert.deepEqual(after.slice(20), before);
});

test('the rule names the salt and the dev share, so another of either gives another text', () => {
  const { rule } = groupRoles({ salt: 'a', devShare: 0.5 });

  assert.equal(
    rule,
    `sha256("a" + ':' + group_key)[0] < 0.5 * 256 ? 'dev' : 'test'`,
  );
  assert.equal(groupRoles({ salt: 'a', devShare: 0.5 }).rule, rule);
  assert.notEqual(groupRoles({ salt: 'b', devShare: 0.5 }).rule, rule);
  assert.notEqual(groupRoles({ salt: 'a', devShare: 0.4 }).rule, rule);
});

test('the groups are the View that was given, and a plain table does not compile', () => {
  type Groups = ConstructorParameters<typeof GroupRoles>[0]['groups'];
  type PlainTable = ReturnType<SQLiteDestination['table']>;
  const groups = new View({
    into: new SQLiteDestination({ path: ':memory:' }),
    name: 'query_groups',
    description: 'The group of each query.',
    columns: { query_id: 'The query.', group_key: 'Its group.' },
    sql: "SELECT 'q1' AS query_id, 'g1' AS group_key",
  });

  const roles = new GroupRoles({ salt: 'a', devShare: 0.5, groups });

  assert.equal(roles.groups, groups);
  // The typecheck proves that the types refuse a plain table.
  true satisfies PlainTable extends Groups ? false : true;
});

test('a dev share of 0 is refused with InvalidDeclaration', () => {
  assert.throws(
    () => groupRoles({ salt: 'a', devShare: 0 }),
    DeclaredValueError,
  );
});

test('a dev share of 1 is refused with InvalidDeclaration', () => {
  assert.throws(
    () => groupRoles({ salt: 'a', devShare: 1 }),
    InvalidDeclaration,
  );
});

test('a dev share that is not a number is refused with InvalidDeclaration', () => {
  assert.throws(
    () => groupRoles({ salt: 'a', devShare: Number.NaN }),
    InvalidDeclaration,
  );
});
