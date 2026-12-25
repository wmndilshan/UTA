/**
 * Business oracle expression engine.
 *
 * A tiny, safe arithmetic/boolean language for contract-declared invariants
 * like `total == subtotal + tax - discount` or
 * `after.balance == before.balance + (request.type == 'credit' ? request.amount : -request.amount)`.
 *
 * NO eval, no Function constructor, no JavaScript execution from test
 * specifications. Identifiers resolve into a plain context object.
 */

type Token =
  | { type: 'num'; value: string; pos: number }
  | { type: 'str'; value: string; pos: number }
  | { type: 'ident'; value: string; pos: number }
  | { type: 'op'; value: string; pos: number };

const OPERATORS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '+', '-', '*', '/', '%', '!', '?', ':', '(', ')', ','];

function lex(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i] as string;
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i;
      while (j < source.length && /[0-9.eE]/.test(source[j] as string)) {
        if ((source[j] === 'e' || source[j] === 'E') && !/[0-9+\-]/.test(source[j + 1] ?? '')) break;
        if ((source[j] === 'e' || source[j] === 'E') && /[+\-]/.test(source[j + 1] ?? '')) j += 1;
        j += 1;
      }
      tokens.push({ type: 'num', value: source.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      let j = i + 1;
      let value = '';
      while (j < source.length && source[j] !== quote) {
        value += source[j];
        j += 1;
      }
      if (source[j] !== quote) throw new SyntaxError(`Unterminated string at position ${i} in expression: ${source}`);
      tokens.push({ type: 'str', value, pos: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let j = i;
      while (j < source.length && /[A-Za-z0-9_.]/.test(source[j] as string)) j += 1;
      tokens.push({ type: 'ident', value: source.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const twoChar = source.slice(i, i + 2);
    const matched = OPERATORS.find((op) => (op.length === 2 ? op === twoChar : op === char));
    if (matched === undefined) {
      throw new SyntaxError(`Unexpected character '${char}' at position ${i} in expression: ${source}`);
    }
    tokens.push({ type: 'op', value: matched, pos: i });
    i += matched.length;
  }
  return tokens;
}

type Ast =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'ident'; path: string }
  | { kind: 'un'; op: string; operand: Ast }
  | { kind: 'bin'; op: string; left: Ast; right: Ast }
  | { kind: 'ternary'; condition: Ast; then: Ast; otherwise: Ast }
  | { kind: 'call'; name: string; args: Ast[] };

const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  '&&': 2,
  '==': 3,
  '!=': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6
};

const FUNCTIONS: Record<string, { arity: number | 'variadic'; apply: (args: unknown[]) => unknown }> = {
  abs: { arity: 1, apply: (args) => Math.abs(requireNumber(args[0], 'abs')) },
  min: { arity: 'variadic', apply: (args) => Math.min(...args.map((a) => requireNumber(a, 'min'))) },
  max: { arity: 'variadic', apply: (args) => Math.max(...args.map((a) => requireNumber(a, 'max'))) },
  len: { arity: 1, apply: (args) => (Array.isArray(args[0]) ? args[0].length : String(args[0] ?? '').length) },
  sum: {
    arity: 1,
    apply: (args) => {
      const array = args[0];
      if (!Array.isArray(array)) throw new Error('sum() expects an array');
      return array.reduce((acc, item) => acc + requireNumber(item, 'sum'), 0);
    }
  },
  round: { arity: 1, apply: (args) => Math.round(requireNumber(args[0], 'round')) },
  floor: { arity: 1, apply: (args) => Math.floor(requireNumber(args[0], 'floor')) },
  ceil: { arity: 1, apply: (args) => Math.ceil(requireNumber(args[0], 'ceil')) }
};

function requireNumber(value: unknown, fn: string): number {
  if (typeof value === 'number') return value;
  throw new Error(`${fn}() expects numbers`);
}

class Parser {
  private position = 0;
  constructor(private readonly tokens: Token[]) {}

  parse(): Ast {
    const ast = this.parseTernary();
    if (this.position < this.tokens.length) {
      throw new SyntaxError(`Unexpected token '${this.peek()?.value}' after expression`);
    }
    return ast;
  }

  private peek(): Token | undefined {
    return this.tokens[this.position];
  }

  private next(): Token {
    const token = this.tokens[this.position];
    if (token === undefined) throw new SyntaxError('Unexpected end of expression');
    this.position += 1;
    return token;
  }

  private expectOp(op: string): void {
    const token = this.next();
    if (token.type !== 'op' || token.value !== op) {
      throw new SyntaxError(`Expected '${op}' but received '${token.value}'`);
    }
  }

  private parseTernary(): Ast {
    const condition = this.parseBinary(0);
    const token = this.peek();
    if (token !== undefined && token.type === 'op' && token.value === '?') {
      this.next();
      const then = this.parseTernary();
      this.expectOp(':');
      const otherwise = this.parseTernary();
      return { kind: 'ternary', condition, then, otherwise };
    }
    return condition;
  }

  private parseBinary(minPrecedence: number): Ast {
    let left = this.parseUnary();
    while (true) {
      const token = this.peek();
      if (token === undefined || token.type !== 'op') break;
      const precedence = BINARY_PRECEDENCE[token.value];
      if (precedence === undefined || precedence < minPrecedence) break;
      this.next();
      const right = this.parseBinary(precedence + 1);
      left = { kind: 'bin', op: token.value, left, right };
    }
    return left;
  }

  private parseUnary(): Ast {
    const token = this.peek();
    if (token !== undefined && token.type === 'op' && (token.value === '-' || token.value === '!')) {
      this.next();
      return { kind: 'un', op: token.value, operand: this.parseUnary() };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Ast {
    const token = this.next();
    if (token.type === 'num') return { kind: 'num', value: Number(token.value) };
    if (token.type === 'str') return { kind: 'str', value: token.value };
    if (token.type === 'ident') {
      const nextToken = this.peek();
      if (nextToken !== undefined && nextToken.type === 'op' && nextToken.value === '(') {
        this.next();
        const args: Ast[] = [];
        if (!(this.peek()?.type === 'op' && this.peek()?.value === ')')) {
          while (true) {
            args.push(this.parseTernary());
            const argToken = this.peek();
            if (argToken !== undefined && argToken.type === 'op' && argToken.value === ',') {
              this.next();
              continue;
            }
            break;
          }
        }
        this.expectOp(')');
        return { kind: 'call', name: token.value, args };
      }
      return { kind: 'ident', path: token.value };
    }
    if (token.type === 'op' && token.value === '(') {
      const inner = this.parseTernary();
      this.expectOp(')');
      return inner;
    }
    throw new SyntaxError(`Unexpected token '${token.value}'`);
  }
}

export interface CompiledExpression {
  source: string;
  evaluate(context: Record<string, unknown>): { ok: true; value: unknown } | { ok: false; error: string };
}

function evaluateAst(node: Ast, context: Record<string, unknown>): unknown {
  switch (node.kind) {
    case 'num':
      return node.value;
    case 'str':
      return node.value;
    case 'ident':
      return resolveIdentifier(node.path, context);
    case 'un': {
      const value = evaluateAst(node.operand, context);
      if (node.op === '-') {
        if (typeof value !== 'number') throw new Error('unary minus expects a number');
        return -value;
      }
      return !truthy(value);
    }
    case 'bin':
      return evaluateBinary(node.op, evaluateAst(node.left, context), evaluateAst(node.right, context));
    case 'ternary':
      return truthy(evaluateAst(node.condition, context))
        ? evaluateAst(node.then, context)
        : evaluateAst(node.otherwise, context);
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (fn === undefined) throw new Error(`unknown function '${node.name}()'`);
      const args = node.args.map((arg) => evaluateAst(arg, context));
      if (fn.arity !== 'variadic' && args.length !== fn.arity) {
        throw new Error(`${node.name}() expects ${fn.arity} argument(s)`);
      }
      if (fn.arity === 'variadic' && args.length === 0) {
        throw new Error(`${node.name}() expects at least one argument`);
      }
      return fn.apply(args);
    }
  }
}

function evaluateBinary(op: string, left: unknown, right: unknown): unknown {
  switch (op) {
    case '&&':
      return truthy(left) ? right : left;
    case '||':
      return truthy(left) ? left : right;
    case '==':
      return looseEqual(left, right);
    case '!=':
      return !looseEqual(left, right);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      if (typeof left === 'number' && typeof right === 'number') {
        switch (op) {
          case '<': return left < right;
          case '<=': return left <= right;
          case '>': return left > right;
          default: return left >= right;
        }
      }
      if (typeof left === 'string' && typeof right === 'string') {
        switch (op) {
          case '<': return left < right;
          case '<=': return left <= right;
          case '>': return left > right;
          default: return left >= right;
        }
      }
      throw new Error(`cannot compare ${describe(left)} ${op} ${describe(right)}`);
    }
    case '+': {
      if (typeof left === 'number' && typeof right === 'number') return left + right;
      if (typeof left === 'string' && typeof right === 'string') return left + right;
      throw new Error(`cannot add ${describe(left)} and ${describe(right)}`);
    }
    case '-':
    case '*':
    case '/':
    case '%': {
      if (typeof left !== 'number' || typeof right !== 'number') {
        throw new Error(`arithmetic expects numbers, received ${describe(left)} ${op} ${describe(right)}`);
      }
      if ((op === '/' || op === '%') && right === 0) {
        throw new Error('division by zero');
      }
      switch (op) {
        case '-': return left - right;
        case '*': return left * right;
        case '/': return left / right;
        default: return left % right;
      }
    }
    default:
      throw new Error(`unknown operator '${op}'`);
  }
}

function looseEqual(left: unknown, right: unknown): boolean {
  if (left === null || right === null) return left === right;
  if (typeof left === 'number' && typeof right === 'number') return left === right;
  if (typeof left === typeof right) return left === right;
  return false;
}

function truthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 0;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  return true;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  return `${typeof value}(${String(value).slice(0, 30)})`;
}

function resolveIdentifier(path: string, context: Record<string, unknown>): unknown {
  const segments = path.split('.');
  let current: unknown = context;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== 'object' || Array.isArray(current)) {
      throw new Error(`cannot descend into ${describe(current)} at '${segment}' in '${path}'`);
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

const compiledCache = new Map<string, CompiledExpression>();

export function compileExpression(source: string): CompiledExpression {
  const cached = compiledCache.get(source);
  if (cached !== undefined) return cached;
  const ast: Ast = new Parser(lex(source)).parse();
  const compiled: CompiledExpression = {
    source,
    evaluate(context) {
      try {
        return { ok: true, value: evaluateAst(ast, context) };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    }
  };
  compiledCache.set(source, compiled);
  return compiled;
}

export interface InvariantEvaluation {
  satisfied: boolean;
  error?: string;
  computed?: unknown;
}

/** Evaluate a contract invariant; evaluation errors are INCONCLUSIVE, not defects. */
export function evaluateInvariant(source: string, context: Record<string, unknown>): InvariantEvaluation {
  try {
    const compiled = compileExpression(source);
    const outcome = compiled.evaluate(context);
    if (!outcome.ok) return { satisfied: false, error: outcome.error };
    if (typeof outcome.value !== 'boolean') {
      return { satisfied: false, error: `invariant '${source}' did not evaluate to a boolean (${typeof outcome.value})` };
    }
    return { satisfied: outcome.value, computed: outcome.value };
  } catch (err) {
    return { satisfied: false, error: `invariant could not be compiled: ${(err as Error).message}` };
  }
}
