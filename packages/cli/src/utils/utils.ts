// Copyright 2020-2025 SubQuery Pte Ltd authors & contributors
// SPDX-License-Identifier: GPL-3.0

import assert from 'assert';
import fs, {existsSync, readFileSync} from 'fs';
import os from 'os';
import path from 'path';
import {input} from '@inquirer/prompts';
import {
  DEFAULT_ENV,
  DEFAULT_ENV_DEVELOP,
  DEFAULT_ENV_DEVELOP_LOCAL,
  DEFAULT_ENV_LOCAL,
  DEFAULT_GIT_IGNORE,
  DEFAULT_MANIFEST,
  DEFAULT_MULTICHAIN_MANIFEST,
  DEFAULT_TS_MANIFEST,
} from '@subql/common';
import {MultichainProjectManifest} from '@subql/types-core';
import axios from 'axios';
import ejs from 'ejs';
import * as yaml from 'js-yaml';
import {rimraf} from 'rimraf';
import ts from 'typescript';
import {ACCESS_TOKEN_PATH} from '../constants';

export async function delay(sec: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, sec * 1000);
  });
}

export async function valueOrPrompt(
  value: string | undefined,
  msg: string,
  error: string
): Promise<NonNullable<string>> {
  if (value) return value;
  try {
    return await input({
      message: msg,
      required: true,
    });
  } catch (e) {
    throw new Error(error);
  }
}

export function addV<T extends string | undefined>(str: T): T {
  // replaced includes to first byte.
  if (str && str[0] !== 'v') {
    return `v${str}` as T;
  }
  return str;
}

export async function checkToken(token_path: string = ACCESS_TOKEN_PATH): Promise<string> {
  const reqInput = () => input({message: 'Token cannot be found, Enter token', required: true});

  const envToken = process.env.SUBQL_ACCESS_TOKEN;
  if (envToken) return envToken;
  if (existsSync(token_path)) {
    try {
      const authToken = readFileSync(token_path, 'utf8');
      if (!authToken) {
        return await reqInput();
      }
      return authToken.trim();
    } catch (e) {
      return reqInput();
    }
  } else {
    return reqInput();
  }
}

export function getOptionalToken(token_path: string = ACCESS_TOKEN_PATH): string | undefined {
  const envToken = process.env.SUBQL_ACCESS_TOKEN;
  if (envToken) return envToken;
  if (existsSync(token_path)) {
    try {
      const authToken = readFileSync(token_path, 'utf8');
      if (!authToken) {
        return undefined;
      }
      return authToken.trim();
    } catch (e) {
      return undefined;
    }
  }
  return undefined;
}

export function errorHandle(e: any, msg: string): Error {
  if (axios.isAxiosError(e) && e?.response?.data) {
    return new Error(`${msg} ${e.response.data.message ?? e.response.data}`);
  }

  return new Error(`${msg} ${e.message}`);
}

export function buildProjectKey(org: string, projectName: string): string {
  return encodeURIComponent(`${org}/${projectName.toLowerCase()}`);
}

export async function renderTemplate(templatePath: string, outputPath: string, templateData: ejs.Data): Promise<void> {
  const data = await ejs.renderFile(templatePath, templateData);
  // Ensure the output directory exists
  const outputDir = path.dirname(outputPath);
  if (!fs.existsSync(outputDir)) {
    await fs.promises.mkdir(outputDir, {recursive: true});
  }
  await fs.promises.writeFile(outputPath, data);
}

export async function prepareDirPath(path: string, recreate: boolean): Promise<void> {
  try {
    await rimraf(path);
    if (recreate) {
      await fs.promises.mkdir(path, {recursive: true});
    }
  } catch (e: any) {
    throw new Error(`Failed to prepare ${path}: ${e.message}`);
  }
}

// oclif's default path resolver only applies when parsed as `--flag path`
// else it would not resolve, hence we need to resolve it manually.
export function resolveToAbsolutePath(inputPath: string): string {
  const regex = new RegExp(`^~(?=$|[/\\\\])`);
  return path.resolve(inputPath.replace(regex, os.homedir()));
}

export function isValidEnum<T extends Record<string, string>>(enumType: T, input: string): input is T[keyof T] {
  return Object.values(enumType).includes(input);
}

export function findReplace(manifest: string, replacer: RegExp, value: string): string {
  return manifest.replace(replacer, value);
}

export function findMatchingIndices(
  content: string,
  startChar: string,
  endChar: string,
  startFrom = 0
): [number, number][] {
  //  JavaScript's regex engine does not support recursive patterns like (?1).
  //  This regex would work in engines that support recursion, such as PCRE (Perl-Compatible Regular Expressions).

  let openCount = 0;
  let startIndex: number | undefined;
  const pairs: [number, number][] = [];

  for (let i = startFrom; i < content.length; i++) {
    if (content[i] === startChar) {
      if (openCount === 0) startIndex = i;
      openCount++;
    } else if (content[i] === endChar) {
      openCount--;
      if (openCount === 0) {
        assert(startIndex !== undefined, 'startIndex should be defined');
        pairs.push([startIndex, i]);
        break;
      }
    }
  }
  if (openCount !== 0) throw new Error(`Unbalanced ${startChar} and ${endChar}`);

  return pairs;
}

function unwrapTsValue(value: ts.Expression): ts.Expression {
  while (
    ts.isAsExpression(value) ||
    ts.isTypeAssertionExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isParenthesizedExpression(value)
  ) {
    value = value.expression;
  }
  return value;
}

function writesTsBinding(expression: ts.Expression, name: string): boolean {
  // In a destructuring target, follow values rather than keys or member names.
  function targets(value: ts.Expression): boolean {
    const target = unwrapTsValue(value);
    if (ts.isIdentifier(target)) return target.text === name;
    if (ts.isSpreadElement(target)) return targets(target.expression);
    if (ts.isArrayLiteralExpression(target)) return target.elements.some(targets);
    if (!ts.isObjectLiteralExpression(target)) return false;
    return target.properties.some((property) => {
      if (ts.isShorthandPropertyAssignment(property)) return property.name.text === name;
      if (ts.isPropertyAssignment(property)) return targets(property.initializer);
      return ts.isSpreadAssignment(property) && targets(property.expression);
    });
  }

  function visit(node: ts.Node): boolean {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isTypeNode(node)) return false;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && targets(node.left)) {
      return true;
    }
    return !!ts.forEachChild(node, visit);
  }
  return visit(expression);
}

// Resolve local object declarations without executing the manifest.
function getTsProperty(source: ts.SourceFile, object: ts.Expression, name: string): ts.Expression | undefined {
  // Aliases capture the binding at their own position, before any later redeclaration.
  function initializerAt(reference: ts.Identifier): ts.Expression | undefined {
    let binding: ts.Expression | undefined;
    for (const statement of source.statements) {
      if (statement.pos >= reference.pos) break;
      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (declaration.end > reference.pos) break;
          if (!declaration.initializer) continue;
          if (ts.isIdentifier(declaration.name) && declaration.name.text === reference.text) {
            binding = declaration.initializer;
          } else if (binding && writesTsBinding(declaration.initializer, reference.text)) {
            binding = undefined;
          }
        }
      } else if (
        binding &&
        ts.isExpressionStatement(statement) &&
        writesTsBinding(statement.expression, reference.text)
      ) {
        binding = undefined;
      }
    }
    return binding;
  }

  // An absent key (undefined) allows an earlier property to win. An unknown
  // spread (null) could override it, so never edit through one.
  const cache = new Map<ts.Expression, ts.Expression | null | undefined>();
  function lookup(expression: ts.Expression): ts.Expression | null | undefined {
    const target = unwrapTsValue(expression);
    if (cache.has(target)) return cache.get(target);
    cache.set(target, null); // Stop cyclic aliases and spreads.
    const value = resolve(target);
    cache.set(target, value);
    return value;
  }
  function resolve(target: ts.Expression): ts.Expression | null | undefined {
    if (ts.isIdentifier(target)) {
      const binding = initializerAt(target);
      return binding ? lookup(binding) : null;
    }
    if (!ts.isObjectLiteralExpression(target)) return null;
    for (const property of [...target.properties].reverse()) {
      if (ts.isSpreadAssignment(property)) {
        const value = lookup(property.expression);
        if (value !== undefined) return value;
        continue;
      }
      const key = property.name;
      if (ts.isComputedPropertyName(key)) {
        const literal = unwrapTsValue(key.expression);
        if (!ts.isStringLiteralLike(literal) && !ts.isNumericLiteral(literal)) return null;
        if (literal.text !== name) continue;
      } else if (key.text !== name) {
        continue;
      }
      if (ts.isPropertyAssignment(property)) return property.initializer;
      return ts.isShorthandPropertyAssignment(property) ? property.name : null;
    }
    return undefined;
  }
  return lookup(object) ?? undefined;
}

function findTsValue(content: string, key: string) {
  // A standalone data source must parse as an object expression, not a block.
  const wrap = content.trimStart().startsWith('{');
  const source = ts.createSourceFile('project.ts', wrap ? `(${content})` : content, ts.ScriptTarget.Latest);

  function visit(node: ts.Node): ts.Expression | undefined {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === key) return node.initializer;
    // Standalone fragments such as "endpoint: '...'" parse as labelled statements.
    if (ts.isLabeledStatement(node) && node.label.text === key && ts.isExpressionStatement(node.statement)) {
      return node.statement.expression;
    }
    return ts.forEachChild(node, visit);
  }

  const exported = source.statements.find(ts.isExportAssignment);
  let field: ts.Expression | undefined;
  if (exported && key === 'dataSources') {
    field = getTsProperty(source, exported.expression, key);
  } else if (exported && key === 'endpoint') {
    const network = getTsProperty(source, exported.expression, 'network');
    field = network && getTsProperty(source, network, key);
  } else {
    field = visit(source);
  }
  if (!field) return undefined;
  const value = unwrapTsValue(field);
  const offset = wrap ? 1 : 0;
  // Init substitutes an expression that cannot retain a literal's `as const`.
  // ABI imports only replace the array inside any existing type assertion.
  const range = key === 'endpoint' ? field : value;
  return {value, start: range.getStart(source) - offset, end: range.end - offset};
}

function readTsStrings(value: ts.Expression, topics = false): string[] | null {
  if (ts.isStringLiteralLike(value)) return [value.text];
  if (!ts.isArrayLiteralExpression(value)) return null;
  const elements = value.elements.map(unwrapTsValue);
  if (elements.every(ts.isStringLiteralLike)) return elements.map((element) => element.text);
  // Only the first topic identifies the event. Later slots can be null wildcards.
  if (topics && elements.length && ts.isStringLiteralLike(elements[0])) return [elements[0].text];
  return null;
}

export function replaceTsEndpoint(content: string, replacement: string): string {
  const field = findTsValue(content, 'endpoint');
  if (!field || !readTsStrings(field.value)) return content;
  return content.slice(0, field.start) + replacement + content.slice(field.end);
}

export function findArrayIndicesTsManifest(content: string, key: string): [number, number] {
  const range = findTsValue(content, key);
  if (!range) throw new Error(`${key} not found`);
  if (!ts.isArrayLiteralExpression(range.value) || content[range.end - 1] !== ']')
    throw new Error(`${key} is not an array`);
  return [range.start, range.end - 1];
}
export function replaceArrayValueInTsManifest(content: string, key: string, newValue: string): string {
  const [startIndex, endIndex] = findArrayIndicesTsManifest(content, key);
  return content.slice(0, startIndex) + newValue + content.slice(endIndex + 1);
}
export function extractArrayValueFromTsManifest(content: string, key: string): string | null {
  const [startIndex, endIndex] = findArrayIndicesTsManifest(content, key);
  return content.slice(startIndex, endIndex + 1);
}

export function extractFromTs(
  manifest: string,
  patterns: {[key: string]: RegExp | undefined}
): {[key: string]: string | string[] | null} {
  const result: {[key: string]: string | string[] | null} = {};
  const arrKeys = ['endpoint', 'topics'];
  const nestArr = ['dataSources', 'handlers'];
  for (const key in patterns) {
    if (!nestArr.includes(key)) {
      const regExp = patterns[key];
      assert(regExp, `Pattern for ${key} is not defined`);
      const field = findTsValue(manifest, key);
      if (!field) {
        result[key] = null;
      } else if (arrKeys.includes(key)) {
        result[key] = readTsStrings(field.value, key === 'topics');
      } else {
        const match = `${key}:${manifest.slice(field.start, field.end)}`.match(regExp);
        result[key] = match ? match[1] : null;
      }
    } else {
      result[key] = extractArrayValueFromTsManifest(manifest, key);
    }
  }

  return result;
}

export function splitArrayString(arrayStr: string): string[] {
  const source = ts.createSourceFile('project.ts', arrayStr, ts.ScriptTarget.Latest);
  const statement = source.statements[0];
  if (!statement || !ts.isExpressionStatement(statement) || !ts.isArrayLiteralExpression(statement.expression))
    return [];
  return statement.expression.elements.map((element) => {
    const text = ts.isStringLiteralLike(element) ? element.text : element.getText(source);
    // Keep line breaks so a line comment cannot swallow the following fields.
    return text.replace(/[ \t]+/g, ' ');
  });
}

// Cold validate on ts manifest, for generate scaffold command
export function validateEthereumTsManifest(manifest: string): boolean {
  const typePattern = /@subql\/types-ethereum/;
  const nodePattern = /@subql\/node-ethereum/;
  return !!typePattern.test(manifest) && !!nodePattern.test(manifest);
}

export function defaultYamlManifestPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_MANIFEST);
}

export function defaultTSManifestPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_TS_MANIFEST);
}

export function defaultEnvPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_ENV);
}

export function defaultEnvDevelopPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_ENV_DEVELOP);
}

export function defaultEnvLocalPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_ENV_LOCAL);
}

export function defaultEnvDevelopLocalPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_ENV_DEVELOP_LOCAL);
}

export function defaultGitIgnorePath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_GIT_IGNORE);
}

export function copyFolderSync(source: string, target: string): void {
  if (!fs.existsSync(target)) {
    fs.mkdirSync(target, {recursive: true});
  }

  fs.readdirSync(source).forEach((item) => {
    const sourcePath = path.join(source, item);
    const targetPath = path.join(target, item);

    if (fs.lstatSync(sourcePath).isDirectory()) {
      copyFolderSync(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  });
}

export function defaultMultiChainYamlManifestPath(projectPath: string): string {
  return path.join(projectPath, DEFAULT_MULTICHAIN_MANIFEST);
}

export function isMultichain(location: string): boolean {
  const multichainContent = yaml.load(readFileSync(location, 'utf8')) as MultichainProjectManifest;
  return !!multichainContent && !!multichainContent.projects;
}

export async function resultToBuffer(req: AsyncIterable<Uint8Array>): Promise<string> {
  const scriptBufferArray: Uint8Array[] = [];
  for await (const res of req) {
    scriptBufferArray.push(res);
  }
  return Buffer.concat(scriptBufferArray.map((u8a) => Buffer.from(u8a))).toString('utf8');
}

/**
 *
 * @param req The ipfs response
 * @param maybe if true any errors will result in undefined being returned
 * @returns
 */
export async function resultToJson<T, B extends boolean>(
  req: AsyncIterable<Uint8Array>,
  maybe: B
): Promise<B extends true ? T | undefined : T> {
  try {
    const str = await resultToBuffer(req);

    return JSON.parse(str);
  } catch (e) {
    if (maybe) return undefined as B extends true ? T | undefined : T;
    throw e;
  }
}
