// Copyright 2020-2025 SubQuery Pte Ltd authors & contributors
// SPDX-License-Identifier: GPL-3.0

import type {QueryBuilder, SQL} from '@subql/x-graphile-build-pg';

type OrderByItem = {alias?: string | null};
type OrderByArg = OrderByItem | OrderByItem[] | null;

// The names of the orders a cursor is for. It can't be used with any other
function getCursorPrefix(queryBuilder: QueryBuilder, orderBy?: OrderByArg): string[] {
  const aliases = [orderBy ?? []].flat().flatMap(({alias}) => alias ?? []);
  return aliases.length ? aliases : (queryBuilder as any).data.cursorPrefix;
}

/**
 * Has the cursor of each row hold its values as text, in place of the JSON that `queryFromResolveData` selects.
 *
 * A JSON number is rounded once it is read into a JS number, and the cursor is then for a place before or after its own
 * row. A JSON null can't be told from a null either.
 */
export function selectCursorAsText(queryBuilder: QueryBuilder, sql: any, orderBy?: OrderByArg): void {
  queryBuilder.beforeLock('selectCursor', () => {
    const orders = queryBuilder.getOrderByExpressionsAndDirections();
    const {data} = queryBuilder as any;

    // Not selected, or a row number
    if (!data.selectCursor || !orders.length || !queryBuilder.isOrderUnique()) {
      return;
    }

    const prefix = getCursorPrefix(queryBuilder, orderBy).map((alias) => sql.literal(alias));
    const values = orders.map(([expression]) => sql.fragment`(${expression})::text`);
    data.selectCursor = sql.fragment`json_build_array(${sql.join(
      [...prefix, sql.fragment`json_build_array(${sql.join(values, ', ')})`],
      ', '
    )})`;
  });
}

/**
 * Limits a query to the rows after (or before) a cursor, in place of `QueryBuilder.addCursorCondition`.
 *
 * That compares each ordered column with `<`, `>` and `=`, none of which holds for a null, so the rows with a null in
 * the column were left out of every page but the first. This also places them where `ORDER BY` does.
 */
export function addCursorCondition(
  queryBuilder: QueryBuilder,
  sql: any,
  cursorValue: any[],
  isAfter: boolean,
  {last, orderBy}: {last?: number | null; orderBy?: OrderByArg}
): void {
  queryBuilder.beforeLock('whereBound', () => {
    queryBuilder.lock('cursorComparator');
    const orders = queryBuilder.getOrderByExpressionsAndDirections();

    // A cursor that is a row number, or can't be used
    if (!orders.length || !queryBuilder.isOrderUnique()) {
      (queryBuilder as any).compiledData.cursorComparator(cursorValue, isAfter);
      return;
    }

    const prefix = cursorValue.slice(0, -1);
    const values = cursorValue[cursorValue.length - 1];

    // A cursor from a query with another order
    if (
      !Array.isArray(values) ||
      values.length !== orders.length ||
      JSON.stringify(prefix) !== JSON.stringify(getCursorPrefix(queryBuilder, orderBy))
    ) {
      queryBuilder.whereBound(sql.fragment`false`, isAfter);
      return;
    }

    const condition = orders.reduceRight(
      (next: SQL, [expression, ascending, builderNullsFirst], i) => {
        // `PgOrderByUnique` reverses this for `last`
        const nullsFirst = last && typeof builderNullsFirst === 'boolean' ? !builderNullsFirst : builderNullsFirst;
        // Postgres sorts a null as larger than any value, unless the order says otherwise
        const nullsAreBeyond = (nullsFirst ?? !ascending) !== isAfter;

        if (values[i] === null) {
          const beyond = nullsAreBeyond ? sql.fragment`false` : sql.fragment`${expression} IS NOT NULL`;
          return sql.fragment`(${beyond} OR (${expression} IS NULL AND ${next}))`;
        }

        const value = sql.value(values[i]);
        const comparison = ascending === isAfter ? sql.fragment`>` : sql.fragment`<`;
        const beyond = nullsAreBeyond
          ? sql.fragment`${expression} ${comparison} ${value} OR ${expression} IS NULL`
          : sql.fragment`${expression} ${comparison} ${value}`;
        return sql.fragment`(${beyond} OR (${expression} = ${value} AND ${next}))`;
      },
      sql.fragment`false`
    );

    queryBuilder.whereBound(condition, isAfter);
  });
}
