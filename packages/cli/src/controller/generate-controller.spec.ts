// Copyright 2020-2025 SubQuery Pte Ltd authors & contributors
// SPDX-License-Identifier: GPL-3.0

import fs from 'fs';
import os from 'os';
import path from 'path';
import {EventFragment, FunctionFragment} from '@ethersproject/abi';
import {DEFAULT_TS_MANIFEST, NETWORK_FAMILY} from '@subql/common';
import {getAbiInterface} from '@subql/common-ethereum';
import {
  EthereumDatasourceKind,
  EthereumHandlerKind,
  EthereumLogFilter,
  EthereumTransactionFilter,
  SubqlRuntimeDatasource as EthereumDs,
} from '@subql/types-ethereum';
import {makeCLIPrompt} from '../adapters/utils';
import {ENDPOINT_REG, FUNCTION_REG, TOPICS_REG} from '../constants';
import {loadDependency} from '../modulars';
import {
  extractArrayValueFromTsManifest,
  extractFromTs,
  findMatchingIndices,
  replaceArrayValueInTsManifest,
  replaceTsEndpoint,
  resolveToAbsolutePath,
  splitArrayString,
} from '../utils';
import {
  constructDatasourcesTs,
  constructDatasourcesYaml,
  constructHandlerProps,
  constructMethod,
  filterExistingMethods,
  filterObjectsByStateMutability,
  generateHandlerName,
  prepareInputFragments,
  removeKeyword,
  tsExtractor,
  tsStringify,
  yamlExtractor,
  SelectedMethod,
  UserInput,
} from './generate-controller';

const mockConstructedFunctions: SelectedMethod[] = [
  {
    name: 'transferFrom',
    method: 'transferFrom(address,address,uint256)',
  },
];

const mockConstructedEvents: SelectedMethod[] = [
  {
    name: 'Approval',
    method: 'Approval(address,address,uint256)',
  },
];

const mockDsFn = (): EthereumDs[] => [
  {
    kind: EthereumDatasourceKind.Runtime,
    startBlock: 1,
    options: {
      abi: 'Erc721',
      address: '',
    },
    assets: {
      erc721: {file: 'erc721.json'},
    } as unknown as Map<string, {file: string}>,
    mapping: {
      file: '',
      handlers: [
        {
          handler: 'handleTransaction',
          kind: EthereumHandlerKind.Call,
          filter: {
            function: 'approve(address,uint256)',
          },
        },
        {
          handler: 'handleLog',
          kind: EthereumHandlerKind.Event,
          filter: {
            topics: ['Transfer(address,address,uint256)'],
          },
        },
      ],
    },
  },
];

const mockDsStr =
  '' +
  '[\n' +
  '{\n' +
  "                kind: 'EthereumDatasourceKind.Runtime',\n" +
  '                startBlock: 4719568,\n' +
  '    \n' +
  '                options: {\n' +
  '                    // Must be a key of assets\n' +
  "                    abi:'erc20',\n" +
  '                    // # this is the contract address for wrapped ether https://etherscan.io/address/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2\n' +
  "                    address:'0x60781C2586D68229fde47564546784ab3fACA982'\n" +
  '                },\n' +
  "                assets: \"new Map([['erc20', { file: './abis/erc20.abi.json' }]])\",\n" +
  '                mapping: {\n' +
  '                    file: "./dist/index.js",\n' +
  '                    handlers: [\n' +
  '                        {\n' +
  "                            kind: 'EthereumHandlerKind.Call',\n" +
  '                            handler: "handleTransaction",\n' +
  '                            filter: {\n' +
  '                                function: "approve(address,uint256)",\n' +
  '                            },\n' +
  '                        },\n' +
  '                        {\n' +
  "                            kind: 'EthereumHandlerKind.Event',\n" +
  '                            handler: "handleLog",\n' +
  '                            filter: {\n' +
  '                                topics: ["Transfer(address,address,uint256)"],\n' +
  '                            },\n' +
  '                        },\n' +
  '                    ],\n' +
  '                },\n' +
  '            },\n' +
  '        ]';

describe('CLI codegen:generate', () => {
  const projectPath = path.join(__dirname, '../../test/schemaTest');
  const abiInterface = getAbiInterface(projectPath, './erc721.json');
  const ethModule = loadDependency(NETWORK_FAMILY.ethereum, process.cwd());
  const abiName = ethModule.parseContractPath('./erc721.json').name;
  const eventFragments = abiInterface.events;
  const functionFragments = filterObjectsByStateMutability(abiInterface.functions);

  it('Construct correct datasources', () => {
    const mockUserInput: UserInput = {
      startBlock: 1,
      functions: mockConstructedFunctions,
      events: mockConstructedEvents,
      abiPath: './abis/erc721.json',
      address: 'aaa',
    };
    const constructedDs = constructDatasourcesYaml(mockUserInput, process.cwd());
    const expectedAsset = new Map();
    expectedAsset.set('Erc721', {file: './abis/erc721.json'});
    expect(constructedDs).toStrictEqual({
      kind: EthereumDatasourceKind.Runtime,
      startBlock: 1,
      options: {
        abi: 'Erc721',
        address: 'aaa',
      },
      assets: expectedAsset,
      mapping: {
        file: './dist/index.js',
        handlers: [
          {
            handler: 'handleTransferFromErc721Tx',
            kind: EthereumHandlerKind.Call,
            filter: {
              function: 'transferFrom(address,address,uint256)',
            },
          },
          {
            handler: 'handleApprovalErc721Log',
            kind: EthereumHandlerKind.Event,
            filter: {
              topics: ['Approval(address,address,uint256)'],
            },
          },
        ],
      },
    });
  });

  it('prepareInputFragments, should return all fragments, if user passes --events="*"', async () => {
    const result = await prepareInputFragments('event', '*', eventFragments, abiName, makeCLIPrompt());
    expect(result).toStrictEqual(abiInterface.events);
  });

  it('prepareInputFragments, no method passed, should prompt through inquirer', async () => {
    // when using ejs, jest spyOn does not work on inquirer
    const inquirer = require('@inquirer/prompts');

    const promptSpy = jest.spyOn(inquirer, 'checkbox').mockResolvedValue(['Approval(address,address,uint256)']);

    const emptyStringPassed = await prepareInputFragments('event', '', eventFragments, abiName, makeCLIPrompt());
    expect(promptSpy).toHaveBeenCalledTimes(1);
    const undefinedPassed = await prepareInputFragments('event', undefined, eventFragments, abiName, makeCLIPrompt());

    expect(emptyStringPassed).toStrictEqual(undefinedPassed);
  });

  it('prepareInputFragments, --functions="transferFrom", should return matching fragment method (cased insensitive)', async () => {
    const result = await prepareInputFragments<FunctionFragment>(
      'function',
      'transferFrom',
      functionFragments,
      abiName,
      makeCLIPrompt()
    );
    const insensitiveInputResult = await prepareInputFragments<FunctionFragment>(
      'function',
      'transFerfrom',
      functionFragments,
      abiName,
      makeCLIPrompt()
    );

    expect(result).toStrictEqual(insensitiveInputResult);
    expect(result).toStrictEqual({
      'transferFrom(address,address,uint256)': abiInterface.functions['transferFrom(address,address,uint256)'],
    });
  });
  it('should throw when passing invalid methods', async () => {
    await expect(
      prepareInputFragments<FunctionFragment>(
        'function',
        'transferFrom(address,address,uint256)',
        functionFragments,
        abiName,
        makeCLIPrompt()
      )
    ).rejects.toThrow("'transferFrom(address' is not a valid function on Erc721");
    await expect(
      prepareInputFragments<FunctionFragment>(
        'function',
        'transferFrom(address from, address to, uint256 tokenid)',
        functionFragments,
        abiName,
        makeCLIPrompt()
      )
    ).rejects.toThrow("'transferFrom(address from' is not a valid function on Erc721");

    await expect(
      prepareInputFragments('function', 'asdfghj', functionFragments, abiName, makeCLIPrompt())
    ).rejects.toThrow("'asdfghj' is not a valid function on Erc721");
  });
  it('Ensure generateHandlerName', () => {
    expect(generateHandlerName('transfer', 'erc721', 'log')).toBe('handleTransferErc721Log');
  });
  it('Ensure ConstructHandlerProps', () => {
    const functionMethods = [{name: 'transfer', method: 'transfer(address,uint256)'}];
    const eventsMethods = [{name: 'Approval', method: 'Approval(address,address,uint256)'}];

    const result = constructHandlerProps([eventsMethods, functionMethods], abiName);
    expect(result).toStrictEqual({
      name: 'Erc721',
      handlers: [
        {
          name: 'handleTransferErc721Tx',
          argName: 'tx',
          argType: 'TransferTransaction',
        },
        {name: 'handleApprovalErc721Log', argName: 'log', argType: 'ApprovalLog'},
      ],
    });
  });
  it('FilterObjectsByStatMutability', () => {
    const mockData = {
      'transfer(address,uint256)': {
        type: 'function',
        name: 'transfer',
        constant: false,
        inputs: [[], []] as any,
        outputs: [[]] as any,
        payable: false,
        stateMutability: 'nonpayable',
        gas: null as any,
        _isFragment: true,
      },
      'allowance(address,address)': {
        type: 'function',
        name: 'allowance',
        constant: true,
        inputs: [[], []] as any,
        outputs: [[]] as any,
        payable: false,
        stateMutability: 'view',
        gas: null as any,
        _isFragment: true,
      },
    };
    const filteredResult = filterObjectsByStateMutability(mockData as any as Record<string, FunctionFragment>);

    expect(filteredResult).toEqual({
      'transfer(address,uint256)': {
        type: 'function',
        name: 'transfer',
        constant: false,
        inputs: [[], []] as any,
        outputs: [[]] as any,
        payable: false,
        stateMutability: 'nonpayable',
        gas: null as any,
        _isFragment: true,
      },
    } as any);
  });
  it('filter out existing methods, input address === undefined && ds address === "", should filter', () => {
    const ds = mockDsFn();
    ds[0].options!.address = '';
    const [cleanEvents, cleanFunctions] = filterExistingMethods(
      eventFragments,
      functionFragments,
      ds,
      undefined,
      yamlExtractor
    );
    // function approve should be filtered out
    // event transfer should be filtered out
    expect(cleanEvents).toStrictEqual({
      'Approval(address,address,uint256)': eventFragments['Approval(address,address,uint256)'],
      'ApprovalForAll(address,address,bool)': eventFragments['ApprovalForAll(address,address,bool)'],
    });
    expect(cleanEvents['Transfer(address,address,uint256)']).toBeFalsy();
    expect(cleanFunctions['approve(address,uint256)']).toBeFalsy();
  });

  it('filter out existing methods, only on matching address', () => {
    const ds = mockDsFn();
    ds[0].options!.address = '0x892476D79090Fa77C6B9b79F68d21f62b46bEDd2';

    const [cleanEvents, cleanFunctions] = filterExistingMethods(
      eventFragments,
      functionFragments,
      ds,
      'zzz',
      yamlExtractor
    );
    const constructedEvents: SelectedMethod[] = constructMethod<EventFragment>(cleanEvents);
    const constructedFunctions: SelectedMethod[] = constructMethod<FunctionFragment>(cleanFunctions);

    console.log(constructedEvents, '|', constructedFunctions);
    // expect(constructedEvents.length).toBe(Object.keys(eventFragments).length);
    // expect(constructedFunctions.length).toBe(Object.keys(functionFragments).length);
  });

  it('filter out existing methods, inputAddress === undefined || "" should filter all ds that contains no address', () => {
    const ds = mockDsFn();
    if (ds[0].options?.address) ds[0].options.address = undefined;
    const [cleanEvents, cleanFunctions] = filterExistingMethods(
      eventFragments,
      functionFragments,
      ds,
      undefined,
      yamlExtractor
    );

    expect(cleanEvents).toStrictEqual({
      'Approval(address,address,uint256)': eventFragments['Approval(address,address,uint256)'],
      'ApprovalForAll(address,address,bool)': eventFragments['ApprovalForAll(address,address,bool)'],
    });
    expect(cleanEvents['Transfer(address,address,uint256)']).toBeFalsy();
    expect(cleanFunctions['approve(address,uint256)']).toBeFalsy();
  });
  it('filter out different formatted filters', () => {
    const ds = mockDsFn();
    ds[0].options!.address = 'zzz';
    const logHandler = ds[0].mapping.handlers[1].filter as EthereumLogFilter;
    const txHandler = ds[0].mapping.handlers[0].filter as EthereumTransactionFilter;
    txHandler.function = 'approve(address to, uint256 tokenId)';
    logHandler.topics = ['Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'];

    // should filter out approve and Transfer
    const [cleanEvents, cleanFunctions] = filterExistingMethods(
      eventFragments,
      functionFragments,
      ds,
      'zzz',
      yamlExtractor
    );
    const constructedEvents: SelectedMethod[] = constructMethod<EventFragment>(cleanEvents);
    const constructedFunctions: SelectedMethod[] = constructMethod<FunctionFragment>(cleanFunctions);

    expect(constructedEvents).toStrictEqual([
      {name: 'Approval', method: 'Approval(address,address,uint256)'},
      {
        name: 'ApprovalForAll',
        method: 'ApprovalForAll(address,address,bool)',
      },
    ]);

    expect(constructedFunctions).toStrictEqual([
      {
        name: 'safeTransferFrom',
        method: 'safeTransferFrom(address,address,uint256)',
      },
      {
        name: 'safeTransferFrom',
        method: 'safeTransferFrom(address,address,uint256,bytes)',
      },
      {
        name: 'setApprovalForAll',
        method: 'setApprovalForAll(address,bool)',
      },
      {
        name: 'transferFrom',
        method: 'transferFrom(address,address,uint256)',
      },
    ]);
  });
  it('removeKeyword, should only remove expect value', () => {
    let inputString = 'event ApprovalForAll(address indexed _owner, address indexed _operator, bool _approved)';
    expect(removeKeyword(inputString)).toBe(
      'ApprovalForAll(address indexed _owner, address indexed _operator, bool _approved)'
    );

    inputString = 'function balanceOf(address _owner) external view returns (uint256)';
    expect(removeKeyword(inputString)).toBe('balanceOf(address _owner) external view returns (uint256)');

    inputString = 'balanceOf(address _owner) external view returns (uint256)';
    expect(removeKeyword(inputString)).toBe('balanceOf(address _owner) external view returns (uint256)');
  });
  it('Able to read from artifacts and abis', () => {
    const mockPath_1 = path.join(__dirname, '../../test/abiTest1/');
    const mockPath_2 = path.join(__dirname, '../../test/abiTest2/');

    expect(getAbiInterface(mockPath_1, 'abis.json')).toBeTruthy();
    expect(getAbiInterface(mockPath_1, 'artifact.json')).toBeTruthy();

    expect(() => getAbiInterface(mockPath_2, 'artifact.json')).toThrow('Provided ABI is not a valid ABI or Artifact');
  });
  it('resolve to absolutePath from tilde', () => {
    const tildePath = '~/Downloads/example.file';
    expect(resolveToAbsolutePath(tildePath)).toBe(`${os.homedir()}/Downloads/example.file`);
  });
  it('resolve to absolutePath from relativePath', () => {
    const abiPath_relative = './packages/cli/test/abiTest1/abis/abis.json';
    expect(resolveToAbsolutePath(abiPath_relative)).toBe(path.join(__dirname, '../../test/abiTest1/abis/abis.json'));
  });
  it('if absolutePath regex should not do anything', () => {
    const absolutePath = '/root/Downloads/example.file';
    expect(resolveToAbsolutePath(absolutePath)).toBe(absolutePath);
  });
  it('filter existing methods', () => {
    const casedInputAddress = '0x60781C2586D68229fde47564546784ab3fACA982'.toLowerCase();

    const [cleanEvents, cleanFunctions] = filterExistingMethods(
      eventFragments,
      functionFragments,
      mockDsStr,
      casedInputAddress,
      tsExtractor
    );
    // should filter out approve fn and transfer event
    expect(Object.keys(cleanEvents).includes('Transfer')).toBe(false);
    expect(Object.keys(cleanFunctions).includes('approval')).toBe(false);
  });
  it('splitArrayString', () => {
    const dsArr =
      '' +
      '[\n' +
      '{\n' +
      "                kind: 'EthereumDatasourceKind.Runtime',\n" +
      '                startBlock: 4719568,\n' +
      '    \n' +
      '                options: {\n' +
      '                    // Must be a key of assets\n' +
      "                    abi:'erc20',\n" +
      '                    // # this is the contract address for wrapped ether https://etherscan.io/address/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2\n' +
      "                    address:'0x60781C2586D68229fde47564546784ab3fACA982'\n" +
      '                },\n' +
      "                assets: \"new Map([['erc20', { file: './abis/erc20.abi.json' }]])\",\n" +
      '                mapping: {\n' +
      '                    file: "./dist/index.js",\n' +
      '                    handlers: [\n' +
      '                        {\n' +
      "                            kind: 'EthereumHandlerKind.Call',\n" +
      '                            handler: "handleTransaction",\n' +
      '                            filter: {\n' +
      '                                function: "approve(address,uint256)",\n' +
      '                            },\n' +
      '                        },\n' +
      '                        {\n' +
      "                            kind: 'EthereumHandlerKind.Event',\n" +
      '                            handler: "handleLog",\n' +
      '                            filter: {\n' +
      '                                topics: ["Transfer(address,address,uint256)"],\n' +
      '                            },\n' +
      '                        },\n' +
      '                    ],\n' +
      '                },\n' +
      '            },\n' +
      '{\n' +
      "                kind: 'EthereumDatasourceKind.Runtime',\n" +
      '                startBlock: 4719568,\n' +
      '    \n' +
      '                options: {\n' +
      '                    // Must be a key of assets\n' +
      "                    abi:'erc20',\n" +
      '                    // # this is the contract address for wrapped ether https://etherscan.io/address/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2\n' +
      "                    address:'0x60781C2586D68229fde47564546784ab3fACA982'\n" +
      '                },\n' +
      "                assets: \"new Map([['erc20', { file: './abis/erc20.abi.json' }]])\",\n" +
      '                mapping: {\n' +
      '                    file: "./dist/index.js",\n' +
      '                    handlers: [\n' +
      '                        {\n' +
      "                            kind: 'EthereumHandlerKind.Call',\n" +
      '                            handler: "handleTransaction",\n' +
      '                            filter: {\n' +
      '                                function: "approve(address,uint256)",\n' +
      '                            },\n' +
      '                        },\n' +
      '                        {\n' +
      "                            kind: 'EthereumHandlerKind.Event',\n" +
      '                            handler: "handleLog",\n' +
      '                            filter: {\n' +
      '                                topics: ["Transfer(address,address,uint256)"],\n' +
      '                            },\n' +
      '                        },\n' +
      '                    ],\n' +
      '                },\n' +
      '            },\n' +
      '        ]';
    expect(splitArrayString(dsArr).length).toBe(2);
  });
  it('Correct constructedDataSourcesTs', () => {
    const mockUserInput: UserInput = {
      startBlock: 1,
      functions: mockConstructedFunctions,
      events: mockConstructedEvents,
      abiPath: './abis/erc721.json',
      address: 'aaa',
    };
    expect(constructDatasourcesTs(mockUserInput, process.cwd())).toStrictEqual(
      `{
    kind: EthereumDatasourceKind.Runtime,
    startBlock: 1,
    options: {
      abi: 'Erc721',
      address: 'aaa',
    },
    assets: new Map([['Erc721', {file: './abis/erc721.json'}]]),
    mapping: {
      file: './dist/index.js',
      handlers: [
  {
    handler: "handleTransferFromErc721Tx",
    kind: EthereumHandlerKind.Call,
    filter: {
      function: "transferFrom(address,address,uint256)"
    }
  },
  {
    handler: "handleApprovalErc721Log",
    kind: EthereumHandlerKind.Event,
    filter: {
      topics: [
        "Approval(address,address,uint256)"
      ]
    }
  }
]
    }
  }`
    );
  });
  it('Construct correct ds for yaml', () => {
    const mockUserInput: UserInput = {
      startBlock: 1,
      functions: mockConstructedFunctions,
      events: mockConstructedEvents,
      abiPath: './abis/erc721.json',
      address: 'aaa',
    };
    expect(constructDatasourcesYaml(mockUserInput, process.cwd())).toStrictEqual({
      kind: EthereumDatasourceKind.Runtime,
      startBlock: 1,
      options: {
        abi: 'Erc721',
        address: 'aaa',
      },
      assets: new Map([['Erc721', {file: './abis/erc721.json'}]]),
      mapping: {
        file: './dist/index.js',
        handlers: [
          {
            handler: 'handleTransferFromErc721Tx',
            kind: EthereumHandlerKind.Call,
            filter: {
              function: 'transferFrom(address,address,uint256)',
            },
          },
          {
            handler: 'handleApprovalErc721Log',
            kind: EthereumHandlerKind.Event,
            filter: {
              topics: ['Approval(address,address,uint256)'],
            },
          },
        ],
      },
    });
  });
  it('tsExtractor should extract existing events and functions from ts-manifest', () => {
    expect(tsExtractor(mockDsStr, '0x60781C2586D68229fde47564546784ab3fACA982'.toLowerCase())).toStrictEqual({
      existingEvents: ['Transfer(address,address,uint256)'],
      existingFunctions: ['approve(address,uint256)'],
    });
    expect(tsExtractor(mockDsStr, 'zzz'.toLowerCase())).toStrictEqual({
      existingEvents: [],
      existingFunctions: [],
    });
  });
  it('findArray indices', async () => {
    // locate dataSources
    const projectPath = path.join(__dirname, '../../test/ts-manifest', DEFAULT_TS_MANIFEST);
    const m = await fs.promises.readFile(projectPath, 'utf8');
    expect(findMatchingIndices(m, '[', ']', m.indexOf(`dataSources: `))).toStrictEqual([[1293, 2720]]);

    // locate handlers in DS
    expect(findMatchingIndices(mockDsStr, '[', ']', mockDsStr.indexOf('handlers: '))).toStrictEqual([[630, 1278]]);
  });
  it('extract from TS manifest', async () => {
    const projectPath = path.join(__dirname, '../../test/ts-manifest', DEFAULT_TS_MANIFEST);
    const m = await fs.promises.readFile(projectPath, 'utf8');
    const v = extractFromTs(m, {
      dataSources: undefined,
      handlers: undefined,
      function: FUNCTION_REG,
      topics: TOPICS_REG,
      endpoint: ENDPOINT_REG,
    });
    expect(v.dataSources).toMatch(
      '[\n' +
        '    {\n' +
        '      kind: EthereumDatasourceKind.Runtime,\n' +
        '      startBlock: 4719568,\n' +
        '\n' +
        '      options: {\n' +
        '        // Must be a key of assets\n' +
        "        abi: 'erc20',\n" +
        '        // # this is the contract address for wrapped ether https://etherscan.io/address/0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2\n' +
        "        address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',\n" +
        '      },\n' +
        "      assets: new Map([['erc20', {file: './abis/erc20.abi.json'}]]),\n" +
        '      mapping: {\n' +
        "        file: './dist/index.js',\n" +
        '        handlers: [\n' +
        '          {\n' +
        '            kind: EthereumHandlerKind.Call,\n' +
        "            handler: 'handleTransaction',\n" +
        '            filter: {\n' +
        '              /**\n' +
        '               * The function can either be the function fragment or signature\n' +
        "               * function: '0x095ea7b3'\n" +
        "               * function: '0x7ff36ab500000000000000000000000000000000000000000000000000000000'\n" +
        '               */\n' +
        "              function: 'approve(address spender, uint256 rawAmount)',\n" +
        '            },\n' +
        '          },\n' +
        '          {\n' +
        '            kind: EthereumHandlerKind.Event,\n' +
        "            handler: 'handleLog',\n" +
        '            filter: {\n' +
        '              /**\n' +
        '               * Follows standard log filters https://docs.ethers.io/v5/concepts/events/\n' +
        '               * address: "0x60781C2586D68229fde47564546784ab3fACA982"\n' +
        '               */\n' +
        "              topics: ['Transfer(address indexed from, address indexed to, uint256 amount)'],\n" +
        '            },\n' +
        '          },\n' +
        '        ],\n' +
        '      },\n' +
        '    },\n' +
        '  ]'
    );

    expect(v.handlers).toMatch(
      '[\n' +
        '          {\n' +
        '            kind: EthereumHandlerKind.Call,\n' +
        "            handler: 'handleTransaction',\n" +
        '            filter: {\n' +
        '              /**\n' +
        '               * The function can either be the function fragment or signature\n' +
        "               * function: '0x095ea7b3'\n" +
        "               * function: '0x7ff36ab500000000000000000000000000000000000000000000000000000000'\n" +
        '               */\n' +
        "              function: 'approve(address spender, uint256 rawAmount)',\n" +
        '            },\n' +
        '          },\n' +
        '          {\n' +
        '            kind: EthereumHandlerKind.Event,\n' +
        "            handler: 'handleLog',\n" +
        '            filter: {\n' +
        '              /**\n' +
        '               * Follows standard log filters https://docs.ethers.io/v5/concepts/events/\n' +
        '               * address: "0x60781C2586D68229fde47564546784ab3fACA982"\n' +
        '               */\n' +
        "              topics: ['Transfer(address indexed from, address indexed to, uint256 amount)'],\n" +
        '            },\n' +
        '          },\n' +
        '        ]'
    );
    expect(v.function).toMatch('approve(address spender, uint256 rawAmount)');
    expect(v.topics?.[0]).toMatch('Transfer(address indexed from, address indexed to, uint256 amount)');
    expect(v.endpoint?.[0]).toMatch('https://eth.api.onfinality.io/public');
  });
  it('ignores commented filters and addresses without losing the next line', () => {
    const sources = `[{
      // address: 'old', handlers: [] }
      options: {address: /* current contract */ 'ABC'},
      mapping: {handlers: [{
        // function: 'wrong()', topics: ['Wrong()']
        filter: {function: 'approve()', topics: /* ] */ ['Transfer()']},
      }]},
    }]`;
    expect(tsExtractor(sources, 'abc')).toStrictEqual({
      existingEvents: ['Transfer()'],
      existingFunctions: ['approve()'],
    });
    expect(tsExtractor(sources, 'old')).toStrictEqual({existingEvents: [], existingFunctions: []});
  });

  it('preserves original source ranges when comments or strings contain array syntax', () => {
    const prefix = `// dataSources: []
      const project = {
        description: "dataSources: [fake]",
        endpoint: 'https://example.org/path/*literal*/',
        dataSources: /* old [example] */ `;
    const sources = `[{/* ] */ mapping: {file: 'a]b', handlers: []}}]`;
    const manifest = prefix + sources + '};';
    expect(extractFromTs(manifest, {dataSources: undefined, endpoint: ENDPOINT_REG})).toStrictEqual({
      dataSources: sources,
      endpoint: ['https://example.org/path/*literal*/'],
    });
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(prefix + '[]};');
  });

  it('reads nested handlers after a template expression without evaluating the manifest', () => {
    const sources =
      "[{options: {address: 'abc'}, mapping: {file: `./${name}.js`, handlers: [{filter: {function: 'send()'}}]}}]";
    expect(tsExtractor(sources, 'abc').existingFunctions).toStrictEqual(['send()']);
  });

  it('keeps type assertions and inline comments around the replaced array', () => {
    const manifest = 'const project = {dataSources: /* keep */ [/* old */] as const};';
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(
      'const project = {dataSources: /* keep */ [] as const};'
    );
  });

  it('reads and replaces only the data sources of the default export', () => {
    const helper = 'const helper = {dataSources : [1]};';
    const manifest = `${helper} const project = {dataSources: [2]}; export default project;`;
    expect(extractArrayValueFromTsManifest(manifest, 'dataSources')).toBe('[2]');
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(
      `${helper} const project = {dataSources: []}; export default project;`
    );
  });

  it('preserves an angle-bracket assertion on an exported array', () => {
    const manifest = 'export default {dataSources: <Source[]>[one]};';
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(
      'export default {dataSources: <Source[]>[]};'
    );
  });

  it('collects every concrete filter after empty and commented filters', () => {
    const sources = `[{options: {address: 'ABC'}, mapping: {handlers: [
      {filter: {function: undefined, topics: []}},
      // {filter: {function: 'ignored()'}},
      {filter: {function: 'approve()'}},
      {filter: {function: 'send()'}},
      {filter: {topics: ['Transfer()']}},
      {filter: {topics: ['Approval()']}},
    ]}}]`;
    expect(tsExtractor(sources, 'abc')).toStrictEqual({
      existingFunctions: ['approve()', 'send()'],
      existingEvents: ['Transfer()', 'Approval()'],
    });
  });

  it('keeps the first event topic when later slots are wildcards', () => {
    const sources = `[{options: {address: 'ABC'}, mapping: {handlers: [
      {filter: {topics: ['Transfer(address,address,uint256)', null]}},
      {filter: {topics: [null, 'ignored']}},
    ]}}]`;
    expect(tsExtractor(sources, 'abc').existingEvents).toEqual(['Transfer(address,address,uint256)']);
    expect(extractFromTs("endpoint: ['https://rpc', null]", {endpoint: ENDPOINT_REG}).endpoint).toBeNull();
  });

  it('follows local aliases of the exported project', () => {
    const manifest = `const project = {network: {endpoint: ['https://rpc']}, dataSources: [one]};
      const alias = project;
      export default alias;`;
    expect(extractFromTs(manifest, {dataSources: undefined, endpoint: ENDPOINT_REG})).toEqual({
      dataSources: '[one]',
      endpoint: ['https://rpc'],
    });
  });

  it('uses the last matching explicit or spread property for reads and edits', () => {
    const project = "const project = {network: {endpoint: ['https://rpc']}, dataSources: [one]};";
    const manifest = `${project} export default {dataSources: [zero], ...project, ...{name: 'test'}};`;
    expect(extractFromTs(manifest, {dataSources: undefined, endpoint: ENDPOINT_REG})).toEqual({
      dataSources: '[one]',
      endpoint: ['https://rpc'],
    });
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(manifest.replace('[one]', '[]'));
    expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest.replace("['https://rpc']", 'rpc'));
    const override = `${project} export default {...project, dataSources: [two]};`;
    expect(replaceArrayValueInTsManifest(override, 'dataSources', '[]')).toBe(override.replace('[two]', '[]'));
  });

  it('stops at cyclic bindings or a later spread that cannot be resolved', () => {
    for (const manifest of [
      'const a = b; const b = a; export default a;',
      'const a = {...b}; const b = {...a}; export default a;',
      'export default {dataSources: [], ...getConfig()};',
    ]) {
      expect(() => replaceArrayValueInTsManifest(manifest, 'dataSources', '[one]')).toThrow('dataSources not found');
    }
  });

  it('resolves local bindings at the reference rather than the end of the file', () => {
    const active = "var project = {network: {endpoint: ['https://active']}, dataSources: [one]};";
    const unused = "var project = {network: {endpoint: ['https://unused']}, dataSources: [two]};";
    for (const manifest of [
      `${active} export default project; ${unused}`,
      `${active} const alias = project; ${unused} export default alias;`,
      `${active} export default project; [project] = [other];`,
      `${active} const alias = project; ({p: project} = src); export default alias;`,
    ]) {
      expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest.replace("['https://active']", 'rpc'));
      expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(manifest.replace('[one]', '[]'));
    }
  });

  it.each(['project', '(project)', '(project as any)', 'project!', '((project!) as any)'])(
    'does not edit an obsolete initializer after assigning to %s',
    (target) => {
      const manifest = `let project = {network: {endpoint: ['https://unused']}, dataSources: [two]};
        ${target} = {network: {endpoint: ['https://active']}, dataSources: [one]};
        export default project;`;
      expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest);
      expect(() => replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toThrow('dataSources not found');
    }
  );

  it.each([
    '[project] = [other]',
    '({p: project} = src)',
    '({project} = src)',
    '[{p: [project = fallback]}] = src',
    '({...project} = src)',
    'foo((project as any) = other)',
    'const result = foo(project = other)',
  ])('does not use the previous binding after %s', (statement) => {
    const manifest = `let project = {network: {endpoint: ['https://unused']}, dataSources: [two]};
      ${statement};
      export default project;`;
    expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest);
    expect(() => extractArrayValueFromTsManifest(manifest, 'dataSources')).toThrow('dataSources not found');
    expect(() => replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toThrow('dataSources not found');
  });

  it('ignores reads, unrelated targets and deferred assignments', () => {
    const manifest = `let project = {network: {endpoint: ['https://active']}, dataSources: [one]};
      [other] = [project];
      ({project: other} = src);
      obj.project = other;
      foo(project);
      const later = () => { project = other; };
      export default project;`;
    expect(extractArrayValueFromTsManifest(manifest, 'dataSources')).toBe('[one]');
    expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest.replace("['https://active']", 'rpc'));
    expect(replaceArrayValueInTsManifest(manifest, 'dataSources', '[]')).toBe(manifest.replace('[one]', '[]'));
  });

  it('distinguishes literal computed keys from unknown overrides', () => {
    const manifest = "export default {network: {endpoint: ['https://rpc']}, dataSources: [one], ['other']: [two]};";
    expect(replaceTsEndpoint(manifest, 'rpc')).toBe(manifest.replace("['https://rpc']", 'rpc'));
    expect(extractArrayValueFromTsManifest(manifest, 'dataSources')).toBe('[one]');
    expect(extractArrayValueFromTsManifest(manifest.replace('other', 'dataSources'), 'dataSources')).toBe('[two]');
    expect(replaceTsEndpoint(manifest.replace("'other'", 'key'), 'rpc')).toBe(manifest.replace("'other'", 'key'));
  });

  it('Should replace value in tsManifetst', async () => {
    const projectPath = path.join(__dirname, '../../test/ts-manifest', DEFAULT_TS_MANIFEST);
    const m = await fs.promises.readFile(projectPath, 'utf8');
    const v = replaceArrayValueInTsManifest(m, 'dataSources', '[{},{}]');
    const r = extractArrayValueFromTsManifest(v, 'dataSources');
    expect(r).toStrictEqual('[{},{}]');
  });
  it('Correct output on tsStringify', () => {
    const mockDs = mockDsFn();
    const v = tsStringify(mockDs[0].mapping.handlers);
    expect(v).toBe(`[
  {
    handler: "handleTransaction",
    kind: "ethereum/TransactionHandler",
    filter: {
      function: "approve(address,uint256)"
    }
  },
  {
    handler: "handleLog",
    kind: "ethereum/LogHandler",
    filter: {
      topics: [
        "Transfer(address,address,uint256)"
      ]
    }
  }
]`);
  });
  it('Split array', () => {
    expect(splitArrayString("[{key: 'value1'},{key: 'value2'}]")).toStrictEqual(["{key: 'value1'}", "{key: 'value2'}"]);
    // trim spacing
    expect(splitArrayString("[{key: 'value1'},{key: 'value2'},  {key:      'value3'}]")).toStrictEqual([
      "{key: 'value1'}",
      "{key: 'value2'}",
      "{key: 'value3'}",
    ]);

    // nested objects
    expect(splitArrayString(`[ "{key: {key: 'value1'}}", "{key: {key: 'value1'}}"]`)).toStrictEqual([
      "{key: {key: 'value1'}}",
      "{key: {key: 'value1'}}",
    ]);
    // nested arrarys and objects
    expect(
      splitArrayString(
        `[ "{key: {key: ['value1']}}", "{key: {key: 'value1'}}",  "{key: [{key: 'value1'}, {key: 'value1'}]}"]`
      )
    ).toStrictEqual([
      "{key: {key: ['value1']}}",
      "{key: {key: 'value1'}}",
      "{key: [{key: 'value1'}, {key: 'value1'}]}",
    ]);
  });
});
