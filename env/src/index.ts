// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// An env: its properties and their values in one place. A property is a value (a number, a
// text, a boolean, or `any`: whatever a payload can carry, as one value), a function, or an object with properties of
// its own. The env keeps the value of every value that has no `get`, and answers the type's four actions from its
// properties. A property is reached by its path, the list of names from the env down to it: `["limits", "high"]`, and
// `[]` for the env itself. A path does not go into a value of the type `any`.
//
//   schema                           what the env holds, as one node. A payload is not read
//   get    ["limits", "high"]        the value there. For an object, the values of its properties by name, and so on
//                                    down. A function has no value
//   set    [["limits", "high"], 28]  sets one value, and gives nothing
//   call   [["nudge"], 2]            runs a function with a payload, or with none, and gives what it gives
//
// It speaks the type as the C library of the same type does: the same payloads, schema and codes. Each action gives a
// promise. A refusal of the env's own is a `PortalError`: `unknown` when nothing is at the path or the payload is of
// another form, `denied` when what is there cannot be done this way, `failed` when a value or a payload is not taken.
// What the program's own `get`, `set` and `call` throw comes as it was thrown.

import { PortalError } from "@ceil-portals/core";

// ───────────────────────────────── types ─────────────────────────────────────

/** The TypeScript type of each type of value. A value of the type `any` has the type that its maker is given. */
type Types = { number: number; string: string; boolean: boolean; any: unknown };

/** A value property, as its maker gives it. `Kept`: the env keeps its value, as it has no `get`. `Value`: the
 * TypeScript type of its value. */
export type ValueProperty<Type extends keyof Types = keyof Types, Kept extends boolean = boolean, Value = Types[Type]> = {
  readonly type: Type;
  /** Its first value. */
  readonly value: Value;
  readonly unit?: string;
  readonly description?: string;
  /** The other side may set it. */
  readonly writable: boolean;
  /** Gives its value each time it is read. */
  readonly get: Kept extends true ? undefined : () => Value | Promise<Value>;
  /** Takes a value that the other side sets, before the env keeps it. What it throws refuses the value. */
  set?(value: Value): void | Promise<void>;
};

/** An object property: properties of its own, by name. */
export type ObjectProperty<Inner extends Properties = Properties> = { readonly type: "object"; readonly description?: string; readonly properties: Inner };

/** Values by name. */
export type Values = { readonly [name: string]: ValueProperty };

/** What a function takes: one value, or several values by name. */
export type Input = ValueProperty | Values;

/** A function property: `call` takes `Taken` and gives `Given`. The values that it takes by name are kept as an object
 * property. */
export type FunctionProperty<Taken extends unknown[] = [input?: unknown], Given = unknown> = {
  readonly type: "function";
  readonly description?: string;
  readonly input?: ValueProperty | ObjectProperty<Values>;
  readonly output?: ValueProperty;
  /** Runs it: with what it takes, when it has an input. */
  call(...input: Taken): Given;
};

export type Property = ValueProperty | ObjectProperty | FunctionProperty;

/** Properties by name. */
export type Properties = { readonly [name: string]: Property };

/** A node of the schema. */
export type Node = {
  /** Its name among its siblings, in every node of a list of children. */
  key?: string;
  type: keyof Types | "function" | "object";
  /** What else is said of it. Left out when nothing is. */
  meta?: { description?: string; unit?: string; writable?: true; input?: Node; output?: Node };
  /** With `object`: its properties, in order. */
  children?: Node[];
};

/** The names that lead from the env down to a property. `[]` is the env itself. */
export type Path = readonly string[];

/** The type's four actions. Each gives a promise. A refusal of the env's own rejects it with a `PortalError`, and what
 * the program's own functions throw rejects it as it was thrown. */
export type EnvActions = {
  /** What the env holds, as one node. */
  schema(): Promise<Node>;
  /** The value at the path. For an object, the values of its properties by name, and so on down. */
  get(path: Path): Promise<unknown>;
  /** Sets the value at the path. */
  set(payload: readonly [path: Path, value: unknown]): Promise<void>;
  /** Runs the function at the path, with the payload or with none, and gives what it gives. */
  call(payload: readonly [path: Path, payload?: unknown]): Promise<unknown>;
};

/** What the env keeps, as the program reads and assigns it: each value that has no `get`, by name, and each object as a
 * store of its own. An object is not assigned as a whole: its values are. */
export type Store<P> = {
  [Name in keyof P as P[Name] extends ValueProperty<keyof Types, true> ? Name : never]: P[Name] extends ValueProperty<keyof Types, true, infer Value> ? Value : never;
} & {
  readonly [Name in keyof P as P[Name] extends ObjectProperty ? Name : never]: P[Name] extends ObjectProperty<infer Inner> ? Store<Inner> : never;
};

/** An env: what `portal.expose` takes, with an `allow` beside it, and its `store`. */
export type Env<P extends Properties = Properties> = {
  readonly id: string;
  readonly description?: string;
  /** The env's type, as `@describe` names it. */
  readonly type: "env";
  readonly actions: EnvActions;
  /** What the env keeps, for the program's own code. Reading gives the kept value, and assigning sets it, without
   * `set`. */
  readonly store: Store<P>;
};

// ───────────────────────────────── the makers ────────────────────────────────

/** What every value is made with. */
type Options<T> = {
  unit?: string;
  description?: string;
  /** The other side may set it. Left out, it may not. */
  writable?: boolean;
  /** Runs when the other side sets it, before the env keeps the value. What it throws refuses the value. */
  set?: (value: T) => void | Promise<void>;
};

/** The maker of one type of value. With `get`, the value is asked for each time it is read, and the env keeps none.
 * Without, the env keeps it, from `value` on. */
export type Maker<Type extends keyof Types> = {
  (options: Options<Types[Type]> & { get: () => Types[Type] | Promise<Types[Type]> }): ValueProperty<Type, false>;
  (options?: Options<Types[Type]> & { value?: Types[Type] }): ValueProperty<Type, true>;
};

/** The maker of a type of value whose first value is `empty` when it is left out. One function makes both forms, and
 * the types of `Maker` say which each gives. */
const maker = <Type extends keyof Types>(type: Type, empty: Types[Type]): Maker<Type> =>
  ((options: Options<Types[Type]> & { value?: Types[Type]; get?: () => Types[Type] | Promise<Types[Type]> } = {}) => ({
    type,
    value: options.value ?? empty,
    unit: options.unit,
    description: options.description,
    writable: options.writable ?? false,
    get: options.get,
    set: options.set,
  })) as Maker<Type>;

/** A number: a JavaScript number that is finite. Its first value is 0 when it is left out. */
export const createNumber = maker("number", 0);
/** A text. Its first value is the empty text when it is left out. */
export const createString = maker("string", "");
/** A boolean. Its first value is false when it is left out. */
export const createBoolean = maker("boolean", false);
/** A value of the type `any`: whatever a payload can carry, a record or a list among them. Nothing checks it. `Value`
 * says what the program takes it to be, and is `unknown` when it is left out. Its first value is null when it is left
 * out. */
export const createAny = maker("any", null) as {
  <Value = unknown>(options: NoInfer<Options<Value> & { get: () => Value | Promise<Value> }>): ValueProperty<"any", false, Value>;
  <Value = unknown>(options?: NoInfer<Options<Value> & { value?: Value }>): ValueProperty<"any", true, Value>;
};

/** An object: properties of its own, by name. What is said of the object itself comes after them. */
export const createObject = <Inner extends Properties>(properties: Inner, options: { description?: string } = {}): ObjectProperty<Inner> => ({
  type: "object",
  description: options.description,
  properties,
});

/** What `call` gets: a value of the input's type, or an object with a value of each input's type by name. */
type Takes<In> = In extends ValueProperty<keyof Types, boolean, infer Value> ? Value : { -readonly [Name in keyof In]: In[Name] extends ValueProperty<keyof Types, boolean, infer Value> ? Value : never };

/** What `call` gives: a value of the output's type, or nothing. Either may come as a promise. */
type Gives<Out> = Out extends ValueProperty<keyof Types, boolean, infer Value> ? Value | Promise<Value> : void | Promise<void>;

/** A function. `input` says what it takes, and `output` what it gives: left out, it takes or gives nothing. */
export const createFunction = <In extends Input | undefined = undefined, Out extends ValueProperty | undefined = undefined>(options: {
  description?: string;
  input?: In;
  output?: Out;
  call: (...input: In extends Input ? [input: Takes<In>] : []) => Gives<Out>;
}): FunctionProperty<In extends Input ? [input: Takes<In>] : [], Gives<Out>> => {
  const { description, output, call } = options;
  // A maker's result says its type as a text. Values by name are an object of such results.
  const given: Input | undefined = options.input;
  const input = given === undefined || typeof given.type === "string" ? (given as ValueProperty | undefined) : createObject(given as Values);
  return { type: "function", description, input, output, call };
};

// ───────────────────────────────── the env ───────────────────────────────────

/** A value of the property's type: a number that is finite, a text, or true or false. Anything is of the type `any`. */
const fits = (property: ValueProperty, value: unknown): boolean =>
  property.type === "any" || (typeof value === property.type && (typeof value !== "number" || Number.isFinite(value)));

/** The other side may set a property when it says `writable`, and there is a place for the value: its `set`, or what
 * the env keeps of a value that has no `get`. */
const settable = (property: Property): property is ValueProperty =>
  property.type !== "object" && property.type !== "function" && property.writable && (property.set !== undefined || property.get === undefined);

/** A payload is what a function takes: one value of its input's type, or an object with each of the input's names once
 * and nothing else, each with a value of its type. */
const takes = (input: ValueProperty | ObjectProperty<Values>, payload: unknown): boolean => {
  if (input.type !== "object") return fits(input, payload);
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return false;
  const names = Object.keys(input.properties);
  return (
    Object.keys(payload).length === names.length &&
    names.every((name) => Object.hasOwn(payload, name) && fits(input.properties[name], (payload as { [name: string]: unknown })[name]))
  );
};

/** What the env keeps of these properties: the first value of each value that has no `get`, by name, and the same for
 * each object. */
const storeOf = (properties: Properties): { [name: string]: unknown } =>
  Object.fromEntries(
    Object.entries(properties).flatMap(([name, property]): [string, unknown][] =>
      property.type === "object" ? [[name, storeOf(property.properties)]] : property.type === "function" || property.get ? [] : [[name, property.value]],
    ),
  );

/** What `get` gives for a property: what its `get` gives, else what the env keeps of it, `kept`. For an object, the
 * values of its properties by name, and so on down. A function has no value, so it is left out. */
const valueOf = async (property: ValueProperty | ObjectProperty, kept: unknown): Promise<unknown> => {
  if (property.type !== "object") return property.get ? property.get() : kept;
  const values: [string, unknown][] = [];
  for (const [name, child] of Object.entries(property.properties))
    if (child.type !== "function") values.push([name, await valueOf(child, (kept as { [name: string]: unknown })[name])]);
  return Object.fromEntries(values);
};

/** A node of the schema: `key` in a list of children, `type`, `meta` when something is said of it, and `children` with
 * an object. A node under `input` or `output` describes a value that travels, and never says `writable`. */
const node = (property: Property, key: string | undefined, travels: boolean): Node => {
  const meta: NonNullable<Node["meta"]> = {};
  if (property.description !== undefined) meta.description = property.description;
  if (property.type !== "object" && property.type !== "function") {
    if (property.unit !== undefined) meta.unit = property.unit;
    if (!travels && settable(property)) meta.writable = true;
  }
  if (property.type === "function" && property.input) meta.input = node(property.input, undefined, true);
  if (property.type === "function" && property.output) meta.output = node(property.output, undefined, true);
  const said: Node = key === undefined ? { type: property.type } : { key, type: property.type };
  if (Object.keys(meta).length > 0) said.meta = meta;
  if (property.type === "object") said.children = Object.entries(property.properties).map(([name, child]) => node(child, name, travels));
  return said;
};

/** An env with these properties. */
export const createEnv = <P extends Properties>(options: { id: string; description?: string; properties: P }): Env<P> => {
  const { id, description, properties } = options;
  const root = createObject(properties);
  const store = storeOf(properties);

  // The property that a path leads to, and where the env keeps it: `holder[name]`. The env itself is kept under the
  // name "" of a holder of its own. Undefined when the path is not a list of texts, or leads nowhere: a name is looked
  // for only among the properties of the object before it.
  const find = (path: unknown) => {
    if (!Array.isArray(path)) return undefined;
    let property: Property = root;
    let holder: { [name: string]: unknown } = { "": store };
    let name = "";
    for (const step of path) {
      if (typeof step !== "string" || property.type !== "object" || !Object.hasOwn(property.properties, step)) return undefined;
      holder = holder[name] as { [name: string]: unknown };
      property = property.properties[step];
      name = step;
    }
    return { property, holder, name };
  };

  const actions: EnvActions = {
    schema: async () => node(root, undefined, false),

    get: async (path: unknown) => {
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      return valueOf(found.property, found.holder[found.name]);
    },

    // A value that is set goes to `set` first, which may refuse it, then into what the env keeps of a value that has
    // no `get`.
    set: async (payload: unknown) => {
      const found = Array.isArray(payload) && payload.length === 2 ? find(payload[0]) : undefined;
      if (!found) throw new PortalError("unknown");
      const { property, holder, name } = found;
      if (!settable(property)) throw new PortalError("denied");
      const value: unknown = (payload as unknown[])[1];
      if (!fits(property, value)) throw new PortalError("failed");
      await property.set?.(value);
      if (property.get === undefined) holder[name] = value;
    },

    // A function with an input is run only with a payload that is what it takes. One whose input is `any` alone takes
    // no payload too, and is then run with nothing. One with no input is run with nothing, and a payload that came is
    // not looked at. With no output, what it gives is not looked at either.
    call: async (payload: unknown) => {
      const found = Array.isArray(payload) && (payload.length === 1 || payload.length === 2) ? find(payload[0]) : undefined;
      if (!found) throw new PortalError("unknown");
      const { property } = found;
      if (property.type !== "function") throw new PortalError("denied"); // only a function is called
      const given: unknown[] = payload as unknown[];
      if (property.input && !takes(property.input, given[1])) throw new PortalError("failed", "the payload is not what it takes");
      const gives = await (property.input && given.length === 2 ? property.call(given[1]) : property.call());
      return property.output ? gives : undefined;
    },
  };

  return { id, description, type: "env", actions, store: store as Store<P> };
};

// ───────────────────────────────── the other side ────────────────────────────

/** What the env holds, as a shape that a program writes by hand: a property as its maker gives it is a value of its
 * type, an object of what its properties hold, or its function. A value of the type `any` stays as its maker gives it,
 * since what it holds may be an object or a list: it is one value all the same. A shape written by hand is one
 * already. */
type Held<X> = X extends ValueProperty<"any"> ? X
  : X extends ValueProperty<keyof Types, boolean, infer Value> ? Value
  : X extends ObjectProperty<infer Inner> ? Held<Inner>
  : X extends FunctionProperty ? X["call"]
  : X extends (...input: never[]) => unknown ? X
  : X extends Properties ? { [Name in keyof X]: Held<X[Name]> }
  : X;

/** What `get` gives for an object: the values of its properties by name, and so on down, with a value of the type `any`
 * as it is. A function has no value. */
type Got<S> = {
  [Name in keyof S as S[Name] extends (...input: never[]) => unknown ? never : Name]: S[Name] extends ValueProperty<"any", boolean, infer Value>
    ? Value
    : S[Name] extends object ? Got<S[Name]> : S[Name];
};

/** A place of an env that says nothing of what it holds: every name is a place, and everything is `unknown`. */
type Open = { schema(): Promise<Node>; get(): Promise<unknown>; set(value: unknown): Promise<void>; call(payload?: unknown): Promise<unknown> } & {
  readonly [name: string]: Open;
};

/** A place under `proxy`, for what the env holds there: a value has `get` and `set`, an object `get` and its names, a
 * function `call`, and each `schema`. A value of the type `any` is a value, whatever it holds. A name that is also one
 * of these is both. `then` is no name of a place. */
export type Place<S> = unknown extends S ? Open : { schema(): Promise<Node> } & ([S] extends [(...input: infer In) => infer Out]
  ? { call(...input: In): Promise<Awaited<Out>> }
  : [S] extends [ValueProperty<"any", boolean, infer Value>]
    ? { get(): Promise<Value>; set(value: Value): Promise<void> }
    : [S] extends [object]
      ? { get(): Promise<Got<S>> } & { readonly [Name in Exclude<keyof S, "then">]: Place<S[Name]> }
      : { get(): Promise<S>; set(value: S): Promise<void> });

/** The other side of an env of this type: the type's actions at a path, and `proxy`. `P` says what the env holds: the
 * makers' object of its properties, or a shape written by hand. Left out, any name is taken and everything is `unknown`. */
export type Remote<P = unknown> = {
  /** The node at the path, found by `key`: the whole node when the path is left out. */
  schema(path?: Path): Promise<Node>;
  /** The value at the path: everything when the path is left out. */
  get(path?: Path): Promise<unknown>;
  /** Sets the value at the path. */
  set(path: Path, value: unknown): Promise<void>;
  /** Runs the function at the path, with the payload or with none. */
  call(path: Path, payload?: unknown): Promise<unknown>;
  /** The env's names, each a step. The last name is what is done, at the place before it. */
  readonly proxy: Place<Held<P>>;
};

/** The other side of an env of this type, from what `open` gives, or anything else with `call`. What the env refuses
 * arrives as it is. */
export const envFromActions = <P = unknown>(env: { call(action: string, payload?: unknown): Promise<unknown> }): Remote<P> => {
  const first: { [name: string]: (path: Path, ...given: unknown[]) => Promise<unknown> } = {
    schema: async (path = []) => {
      let node = (await env.call("schema")) as Node | undefined;
      for (const name of path) node = node?.children?.find((child) => child.key === name);
      if (!node) throw new PortalError("unknown");
      return node;
    },
    get: (path = []) => env.call("get", path),
    set: (path, value) => env.call("set", [path, value]),
    call: (path, payload) => env.call("call", payload === undefined ? [path] : [path, payload]),
  };

  // A place is a path. Each name read is the place one step down, kept on the place, and a call runs the first level's
  // function of the last name, at the place before it. Any other call throws at once, so a place turned into text or
  // JSON fails there and leaves no promise behind. `then` and symbols answer nothing, so a place is no promise.
  const place = (path: Path): unknown => {
    const children: { [name: string]: unknown } = Object.create(null);
    return new Proxy(() => {}, {
      get: (_, name) => (typeof name === "string" && name !== "then" ? (children[name] ??= place([...path, name])) : undefined),
      apply: (_, __, given: unknown[]) => {
        const last = path.at(-1);
        if (last !== undefined && Object.hasOwn(first, last)) return first[last](path.slice(0, -1), ...given);
        throw new PortalError("unknown", `${JSON.stringify(path)} does not end in one of ${Object.keys(first).join(", ")}`);
      },
    });
  };

  return { ...first, proxy: place([]) } as Remote<P>;
};
