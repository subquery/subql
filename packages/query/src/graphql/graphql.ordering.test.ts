// Copyright 2020-2025 SubQuery Pte Ltd authors & contributors
// SPDX-License-Identifier: GPL-3.0

import {getPostGraphileBuilder} from '@subql/x-postgraphile-core';
import {ApolloServer, ExpressContext} from 'apollo-server-express';
import {Pool} from 'pg';
import {Config} from '../configure';
import {plugins} from './plugins';

jest.mock('../yargs', () => {
  const actualModule = jest.requireActual('../yargs');
  const getYargsOption = jest.fn(() => ({argv: {name: 'test', aggregate: true, 'query-limit': 100}}));
  const argv = (arg: string) => getYargsOption().argv[arg as 'name'];
  return {...actualModule, getYargsOption, argv};
});

describe('Ordering, paging and grouping of historical entities', () => {
  const dbSchema = 'subquery_ordering';
  const config = new Config({});

  const pool: Pool = new Pool({
    user: config.get('DB_USER'),
    password: config.get('DB_PASS'),
    host: config.get('DB_HOST_READ') ?? config.get('DB_HOST'),
    port: config.get('DB_PORT'),
    database: config.get('DB_DATABASE'),
  });

  let server: ApolloServer<ExpressContext>;

  async function query(source: string): Promise<any> {
    const {data, errors} = await server.executeOperation({query: source});
    expect(errors).toBeUndefined();
    return data;
  }

  const ids = ({nodes}: {nodes: {id: string}[]}) => nodes.map(({id}) => id);

  beforeAll(async () => {
    await pool.query(`
      CREATE SCHEMA ${dbSchema};
      CREATE TABLE ${dbSchema}.assets (
        _id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        id text NOT NULL,
        name text,
        _block_range int8range NOT NULL
      );
      CREATE TABLE ${dbSchema}.holders (
        _id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        id text NOT NULL,
        asset_id text NOT NULL,
        rank numeric,
        data jsonb,
        _block_range int8range NOT NULL
      );
      CREATE TABLE ${dbSchema}.holdings (
        _id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        id text NOT NULL,
        holder_id text NOT NULL,
        portfolio text,
        amount numeric NOT NULL,
        price numeric NOT NULL,
        ratio double precision NOT NULL,
        _block_range int8range NOT NULL
      );
      COMMENT ON TABLE ${dbSchema}.holders IS
        E'@foreignKey (asset_id) REFERENCES assets (id)|@foreignFieldName holders';
      COMMENT ON TABLE ${dbSchema}.holdings IS
        E'@foreignKey (holder_id) REFERENCES holders (id)|@foreignFieldName holdings';

      -- a1 is renamed at block 50
      INSERT INTO ${dbSchema}.assets (id, name, _block_range) VALUES
        ('a1', 'Zebra', '[1,50)'), ('a1', 'Apple', '[50,)'), ('a2', 'Mango', '[1,)'), ('a3', 'Pear', '[1,)');
      INSERT INTO ${dbSchema}.holders (id, asset_id, rank, data, _block_range) VALUES
        ('h1', 'a1', 2, 'null', '[1,)'), ('h2', 'a2', NULL, NULL, '[1,)'), ('h3', 'a3', 1, '"x"', '[1,)'),
        ('h4', 'a3', NULL, '[1]', '[1,)'), ('h5', 'a3', 2, '{"a": 1}', '[1,)');
      -- a JS number can't hold any of the prices
      INSERT INTO ${dbSchema}.holdings (id, holder_id, portfolio, amount, price, ratio, _block_range) VALUES
        ('p1', 'h1', 'x', 9, 36.6666666666666667, 9, '[1,)'),
        ('p2', 'h2', NULL, 10, 9007199254740993, 10, '[1,)'),
        ('p3', 'h3', 'x', 100, 9007199254740995, 'Infinity', '[1,)');
    `);

    const builder = await getPostGraphileBuilder(pool, [dbSchema], {
      replaceAllPlugins: plugins,
      subscriptions: true,
      dynamicJson: true,
    });
    server = new ApolloServer({schema: builder.buildSchema(), context: {pgClient: pool}});
  });

  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${dbSchema} CASCADE;`);
    await pool.end();
  });

  describe('by a column of a related entity', () => {
    const order = '[ASSET_BY_ASSET_ID__NAME_ASC, ID_ASC]';

    it('uses the latest version of the related entity', async () => {
      const {holders} = await query(`{ holders(orderBy: ${order}) { nodes { id } } }`);
      expect(ids(holders)).toEqual(['h1', 'h2', 'h3', 'h4', 'h5']);
    });

    it('uses the version at the requested height', async () => {
      const {holders} = await query(`{ holders(blockHeight: "10", orderBy: ${order}) { nodes { id } } }`);
      expect(ids(holders)).toEqual(['h2', 'h3', 'h4', 'h5', 'h1']);
    });

    it('uses the height of the parent query in a nested one', async () => {
      const {assets} = await query(
        `{ assets(blockHeight: "10", orderBy: ID_ASC) { nodes { holders(orderBy: ${order}) { nodes { id } } } } }`
      );
      expect(assets.nodes.map((asset: any) => ids(asset.holders))).toEqual([['h1'], ['h2'], ['h3', 'h4', 'h5']]);
    });
  });

  describe('by an aggregate of related entities', () => {
    it.each(['SUM', 'MIN', 'MAX', 'AVERAGE'])('compares %s of a number as a number', async (aggregate) => {
      const {holders} = await query(
        `{ holders(filter: {holdingsExist: true}, orderBy: HOLDINGS_${aggregate}_AMOUNT_ASC) { nodes { id } } }`
      );
      expect(ids(holders)).toEqual(['h1', 'h2', 'h3']);
    });

    it('orders by the sum of a column with an infinite value', async () => {
      const {holders} = await query(
        `{ holders(filter: {holdingsExist: true}, orderBy: HOLDINGS_SUM_RATIO_DESC) { nodes { id } } }`
      );
      expect(ids(holders)).toEqual(['h3', 'h2', 'h1']);
    });

    it('still orders by the minimum of a column that is not a number', async () => {
      const {holders} = await query(
        `{ holders(filter: {holdingsExist: true}, orderBy: HOLDINGS_MIN_ID_DESC) { nodes { id } } }`
      );
      expect(ids(holders)).toEqual(['h3', 'h2', 'h1']);
    });
  });

  it('groups by a column that can be null', async () => {
    const {holdings} = await query(`{ holdings { groupedAggregates(groupBy: PORTFOLIO) { keys sum { amount } } } }`);
    expect(holdings.groupedAggregates).toHaveLength(2);
    expect(holdings.groupedAggregates).toEqual(
      expect.arrayContaining([
        {keys: ['x'], sum: {amount: '109'}},
        {keys: [null], sum: {amount: '10'}},
      ])
    );
  });

  describe('paging', () => {
    const page = async (args: string) => {
      const {holders} = await query(
        `{ holders(${args}) { nodes { id } pageInfo { startCursor endCursor hasNextPage hasPreviousPage } } }`
      );
      return holders;
    };

    const orders = [
      // A column that can be null
      'RANK',
      // A column with both a JSON null and a null
      'DATA',
      // Numbers that a JS number can't hold. For a holder with no holdings the average is null and the sum is 0
      'HOLDINGS_AVERAGE_PRICE',
      'HOLDINGS_SUM_PRICE',
    ].flatMap((column) =>
      ['ASC', 'DESC'].flatMap((direction) =>
        ['', ', orderByNull: NULLS_FIRST', ', orderByNull: NULLS_LAST'].map(
          (nulls) => `orderBy: [${column}_${direction}, ID_ASC]${nulls}`
        )
      )
    );

    it.each(orders)('reads every row once, forwards, with %s', async (order) => {
      const all = ids(await page(order));
      expect(all).toHaveLength(5);

      const read: string[] = [];
      let more = true;
      for (let after = ''; more && read.length <= all.length; ) {
        const result = await page(`first: 1, ${order}${after}`);
        read.push(...ids(result));
        more = result.pageInfo.hasNextPage;
        after = `, after: "${result.pageInfo.endCursor}"`;
      }
      expect(read).toEqual(all);
    });

    it.each(orders)('reads every row once, backwards, with %s', async (order) => {
      const all = ids(await page(order));

      const read: string[] = [];
      let more = true;
      for (let before = ''; more && read.length <= all.length; ) {
        const result = await page(`last: 1, ${order}${before}`);
        read.unshift(...ids(result));
        more = result.pageInfo.hasPreviousPage;
        before = `, before: "${result.pageInfo.startCursor}"`;
      }
      expect(read).toEqual(all);
    });

    it.each(orders)('reads the rows on each side of a cursor with %s', async (order) => {
      const all = ids(await page(order));

      for (let i = 0; i < all.length; i++) {
        const {pageInfo} = await page(`first: 1, offset: ${i}, ${order}`);
        const cursor = pageInfo.endCursor;
        expect(ids(await page(`${order}, before: "${cursor}"`))).toEqual(all.slice(0, i));
        expect(ids(await page(`${order}, after: "${cursor}"`))).toEqual(all.slice(i + 1));
        expect(ids(await page(`last: 2, ${order}, before: "${cursor}"`))).toEqual(all.slice(Math.max(0, i - 2), i));
        expect(ids(await page(`last: 2, ${order}, after: "${cursor}"`))).toEqual(all.slice(i + 1).slice(-2));
      }
    });
  });
});
