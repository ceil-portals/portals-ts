// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// An env: its properties and their values in one place. A property is a value (a number, a text, a boolean, `any`:
// whatever a payload can carry, as one value, or an array: a list of values of one shape), a function, or an object
// with properties of its own. The env keeps the value of every value that has no `get`, and answers the type's five
// actions from its properties. A property is reached by its path, the list of names from the env down to it:
// `["limits", "high"]`, and `[]` for the env itself. A path does not go into a value of the type `any`, nor into an
// array. A value may also be of a type of the program's own: the schema says the program's word for it, and the env
// takes the value as it takes one of the type `any`.
//
//   schema                            what the env holds, as one node. A payload is not read
//   get     ["limits", "high"]        the value there. For an object, the values of its properties by name, and so on
//                                     down. A function has no value
//   set     [["limits", "high"], 28]  sets one value, and gives nothing
//   call    [["nudge"], 2]            runs a function with a payload, or with none, and gives what it gives
//   observe [["limits"]]              from then on, calls the caller's `changed` with the path of each change there,
//                                     above it or under it, and gives nothing. [["limits"], true] stops it
//
// It speaks the type as the C library of the same type does: the same payloads, schema and codes. It has besides what
// that one has not: `observe`, the types `any` and `array`, types of a program's own, and numbers that are not whole
// or are outside 32 bits.
// Each action gives a promise. A refusal of the env's own is a `PortalError`: `unknown` when nothing is at the path or
// the payload is of another form, `denied` when what is there cannot be done this way, `failed` when a value or a
// payload is not taken. What the program's own `get`, `set` and `call` throw comes as it was thrown.

import { PortalError, type OpenOptions, type Portal } from "@ceil-portals/core";

// ───────────────────────────────── types ─────────────────────────────────────

/** The TypeScript type of each type of value. A value of the type `any` has the type that its maker is given, and an
 * array is a list of what its `of` takes. */
type Types = { number: number; string: string; boolean: boolean; any: unknown; array: unknown[] };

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
  /** With `array`: what one element is, one value or values by name. */
  readonly of?: ValueProperty | ObjectProperty<Values>;
  /** With a type of the program's own: its word, which the schema says as the type. Such a value has the type `any`
   * here, and the env takes it so. */
  readonly custom?: string;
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
  /** One of the env's own types, or the word of a type of a program's own. */
  type: keyof Types | "function" | "object" | (string & {});
  /** What else is said of it. Left out when nothing is. */
  meta?: { description?: string; unit?: string; writable?: true; input?: Node; output?: Node };
  /** With `array`: what one element is, as a node. */
  of?: Node;
  /** With `object`: its properties, in order. */
  children?: Node[];
};

/** The names that lead from the env down to a property. `[]` is the env itself. */
export type Path = readonly string[];

/** Who `observe` tells of a change: the caller that the portals core hands an action, or anything else with its
 * `connection` and `call`. An observer is known by its connection. */
type Observer = { readonly connection: string; call(action: string, payload: unknown): Promise<unknown> };

/** The type's five actions. Each gives a promise. A refusal of the env's own rejects it with a `PortalError`, and what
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
  /** From `[path]` on, calls the caller's `changed` with the path of each change at the path, above it or under it.
   * `[path, true]` stops it. */
  observe(payload: readonly [path: Path, stop?: boolean], caller: Observer): Promise<void>;
};

/** What the env keeps, as the program reads and assigns it: each value that has no `get`, by name, and each object as a
 * store of its own. An object is not assigned as a whole: its values are. */
export type Store<P> = {
  [Name in keyof P as P[Name] extends ValueProperty<keyof Types, true> ? Name : never]: P[Name] extends ValueProperty<keyof Types, true, infer Value> ? Value : never;
} & {
  readonly [Name in keyof P as P[Name] extends ObjectProperty ? Name : never]: P[Name] extends ObjectProperty<infer Inner> ? Store<Inner> : never;
};

/** An env: what `portal.expose` takes, with an `allow` beside it, its `store`, and `changed`. */
export type Env<P extends Properties = Properties> = {
  readonly id: string;
  readonly description?: string;
  /** The env's type, as `@describe` names it. */
  readonly type: "env";
  readonly actions: EnvActions;
  /** What the env keeps, for the program's own code. Reading gives the kept value, and assigning sets it, without
   * `set`, and tells who observes it. */
  readonly store: Store<P>;
  /** Tells who observes it that the value at the path changed: a value with a `get`, or a kept array or value of the
   * type `any` that the program changed in place. Throws a `TypeError` when the path leads to no property. */
  changed(path: Path): void;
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

/** What `call` gets, and what one element of an array is: a value of the input's type, or an object with a value of
 * each input's type by name. */
type Takes<In> = In extends ValueProperty<keyof Types, boolean, infer Value> ? Value : { -readonly [Name in keyof In]: In[Name] extends ValueProperty<keyof Types, boolean, infer Value> ? Value : never };

/** What `call` gives: a value of the output's type, or nothing. Either may come as a promise. */
type Gives<Out> = Out extends ValueProperty<keyof Types, boolean, infer Value> ? Value | Promise<Value> : void | Promise<void>;

/** What is taken as one value, from what the program wrote: a value maker as it is, or values by name as an object
 * property. A maker's result says its type as a text. Values by name are an object of such results. */
const taken = (given: Input): ValueProperty | ObjectProperty<Values> => (typeof given.type === "string" ? (given as ValueProperty) : createObject(given as Values));

/** A function. `input` says what it takes, and `output` what it gives: left out, it takes or gives nothing. */
export const createFunction = <In extends Input | undefined = undefined, Out extends ValueProperty | undefined = undefined>(options: {
  description?: string;
  input?: In;
  output?: Out;
  call: (...input: In extends Input ? [input: Takes<In>] : []) => Gives<Out>;
}): FunctionProperty<In extends Input ? [input: Takes<In>] : [], Gives<Out>> => {
  const { description, output, call } = options;
  const given: Input | undefined = options.input;
  return { type: "function", description, input: given === undefined ? undefined : taken(given), output, call };
};

/** An array: a list of values of one shape. `of` says what one element is, in the two forms of a function's `input`:
 * one value maker, or values by name. Its first value is an empty list of its own when it is left out. One function
 * makes both forms, as `maker` does. */
export const createArray = ((options: Options<unknown[]> & { of: Input; value?: unknown[]; get?: () => unknown[] | Promise<unknown[]> }) => ({
  type: "array",
  value: options.value ?? [],
  unit: options.unit,
  description: options.description,
  writable: options.writable ?? false,
  of: taken(options.of),
  get: options.get,
  set: options.set,
})) as {
  <Of extends Input>(options: { of: Of } & NoInfer<Options<Takes<Of>[]> & { get: () => Takes<Of>[] | Promise<Takes<Of>[]> }>): ValueProperty<"array", false, Takes<Of>[]>;
  <Of extends Input>(options: { of: Of } & NoInfer<Options<Takes<Of>[]> & { value?: Takes<Of>[] }>): ValueProperty<"array", true, Takes<Of>[]>;
};

/** The words of the env's own types. A type of the program's own has none of them. */
const OWN = ["number", "string", "boolean", "any", "array", "function", "object"];

/** A value of a type of the program's own. `type` is its word: the schema says it as the type, and what it means is
 * for the two sides to agree on. The env takes the value as it takes one of the type `any`: whatever a payload can
 * carry, as one value, and nothing checks it. `Value` says what the program takes it to be, and is `unknown` when it
 * is left out. Its first value is null when it is left out. A word of the env's own types, the empty text, and what is
 * no text are wrong arguments: a `TypeError`. */
export const createCustom = ((options: Options<unknown> & { type: string; value?: unknown; get?: () => unknown }) => {
  if (typeof options?.type !== "string" || options.type === "" || OWN.includes(options.type))
    throw new TypeError(`${JSON.stringify(options?.type)} is not the word of a type of the program's own`);
  return {
    type: "any",
    custom: options.type,
    value: options.value ?? null,
    unit: options.unit,
    description: options.description,
    writable: options.writable ?? false,
    get: options.get,
    set: options.set,
  };
}) as {
  <Value = unknown>(options: NoInfer<{ type: string } & Options<Value> & { get: () => Value | Promise<Value> }>): ValueProperty<"any", false, Value>;
  <Value = unknown>(options: NoInfer<{ type: string } & Options<Value> & { value?: Value }>): ValueProperty<"any", true, Value>;
};

// ───────────────────────────────── the env ───────────────────────────────────

/** A value of the property's type: a number that is finite, a text, true or false, or a list whose every element is
 * what the array's `of` takes. Anything is of the type `any`. */
const fits = ({ type, of }: ValueProperty, value: unknown): boolean =>
  type === "any" ||
  (of ? Array.isArray(value) && value.every((element) => takes(of, element)) : typeof value === type && (typeof value !== "number" || Number.isFinite(value)));

/** One path is the other, or above it or under it: the names that both have are the same. */
const along = (one: Path, other: Path): boolean => one.every((name, at) => at >= other.length || name === other[at]);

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

/** What the env keeps of these properties, as the program reads and assigns it: each value that has no `get`, from its
 * first value on, by name, and each object as a store of its own. Assigning keeps the value, and hands its path to
 * `tell`. `at` is the path of these properties. */
const storeOf = (properties: Properties, tell: (path: Path) => void, at: Path = []): { [name: string]: unknown } => {
  const store: { [name: string]: unknown } = {};
  for (const [name, property] of Object.entries(properties)) {
    if (property.type === "object") Object.defineProperty(store, name, { enumerable: true, value: storeOf(property.properties, tell, [...at, name]) });
    else if (property.type !== "function" && property.get === undefined) {
      let kept = property.value;
      Object.defineProperty(store, name, {
        enumerable: true,
        get: () => kept,
        set: (value: unknown) => {
          kept = value;
          tell([...at, name]);
        },
      });
    }
  }
  return store;
};

/** What `get` gives for a property: what its `get` gives, else what the env keeps of it, `kept`. For an object, the
 * values of its properties by name, and so on down. A function has no value, so it is left out. */
const valueOf = async (property: ValueProperty | ObjectProperty, kept: unknown): Promise<unknown> => {
  if (property.type !== "object") return property.get ? property.get() : kept;
  const values: [string, unknown][] = [];
  for (const [name, child] of Object.entries(property.properties))
    if (child.type !== "function") values.push([name, await valueOf(child, (kept as { [name: string]: unknown })[name])]);
  return Object.fromEntries(values);
};

/** A node of the schema: `key` in a list of children, `type`, `meta` when something is said of it, `of` with an array,
 * and `children` with an object. A node under `input`, `output` or `of` describes a value that travels, and never says
 * `writable`. */
const node = (property: Property, key: string | undefined, travels: boolean): Node => {
  const meta: NonNullable<Node["meta"]> = {};
  if (property.description !== undefined) meta.description = property.description;
  if (property.type !== "object" && property.type !== "function") {
    if (property.unit !== undefined) meta.unit = property.unit;
    if (!travels && settable(property)) meta.writable = true;
  }
  if (property.type === "function" && property.input) meta.input = node(property.input, undefined, true);
  if (property.type === "function" && property.output) meta.output = node(property.output, undefined, true);
  // A value of a type of the program's own says the program's word.
  const type = property.type !== "object" && property.type !== "function" && property.custom !== undefined ? property.custom : property.type;
  const said: Node = key === undefined ? { type } : { key, type };
  if (Object.keys(meta).length > 0) said.meta = meta;
  if (property.type === "array" && property.of) said.of = node(property.of, undefined, true);
  if (property.type === "object") said.children = Object.entries(property.properties).map(([name, child]) => node(child, name, travels));
  return said;
};

/** An env with these properties. */
export const createEnv = <P extends Properties>(options: { id: string; description?: string; properties: P }): Env<P> => {
  const { id, description, properties } = options;
  const root = createObject(properties);
  // Who is told of a change: each observer by its connection, with its caller and the paths that it observes, each
  // under its JSON.
  const observers = new Map<string, { caller: Observer; paths: Map<string, Path> }>();

  // A change at the path: each observer of the path, of a path above it or of one under it is called once, with
  // `changed` and the path, and nothing waits for it. An observer that is gone, or that has no `changed`, is
  // forgotten. Any other answer is not looked at.
  const tell = (path: Path): void => {
    for (const [connection, { caller, paths }] of observers)
      if ([...paths.values()].some((observed) => along(observed, path)))
        caller.call("changed", path).catch((thrown: unknown) => {
          if (thrown instanceof PortalError && (thrown.code === "gone" || thrown.code === "unknown")) observers.delete(connection);
        });
  };
  const store = storeOf(properties, tell);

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
    // no `get`. What the env keeps is assigned through `store`, which tells who observes it, and a value with a `get`
    // is told of here.
    set: async (payload: unknown) => {
      const [path, value] = Array.isArray(payload) && payload.length === 2 ? payload : [];
      const found = find(path);
      if (!found) throw new PortalError("unknown");
      const { property, holder, name } = found;
      if (!settable(property)) throw new PortalError("denied");
      if (!fits(property, value)) throw new PortalError("failed");
      await property.set?.(value);
      if (property.get === undefined) holder[name] = value;
      else tell(path);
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

    // The caller's connection observes the path from `[path]` on, once however often it starts, until `[path, true]`.
    // Stopping what is not observed does nothing.
    observe: async (payload: unknown, caller: Observer) => {
      const [path, stop] = Array.isArray(payload) ? payload : [];
      const found = Array.isArray(payload) && (payload.length === 1 || (payload.length === 2 && typeof stop === "boolean")) ? find(path) : undefined;
      if (!found) throw new PortalError("unknown");
      if (found.property.type === "function") throw new PortalError("denied"); // a function has no value
      const observer = observers.get(caller.connection) ?? { caller, paths: new Map<string, Path>() };
      if (stop) observer.paths.delete(JSON.stringify(path));
      else observer.paths.set(JSON.stringify(path), path);
      if (observer.paths.size > 0) observers.set(caller.connection, observer);
      else observers.delete(caller.connection);
    },
  };

  return {
    id,
    description,
    type: "env",
    actions,
    store: store as Store<P>,
    changed: (path) => {
      if (!find(path)) throw new TypeError(`${JSON.stringify(path)} leads to no property`);
      tell(path);
    },
  };
};

// ───────────────────────────────── the other side ────────────────────────────

/** What the env holds, as a shape that a program writes by hand: a property as its maker gives it is a value of its
 * type, an object of what its properties hold, or its function. A value of the type `any` stays as its maker gives it,
 * since what it holds may be an object or a list: it is one value all the same. An array is its list, which a place
 * takes as one value. A shape written by hand is one already. */
type Held<X> = X extends ValueProperty<"any"> ? X
  : X extends ValueProperty<keyof Types, boolean, infer Value> ? Value
  : X extends ObjectProperty<infer Inner> ? Held<Inner>
  : X extends FunctionProperty ? X["call"]
  : X extends (...input: never[]) => unknown ? X
  : X extends Properties ? { [Name in keyof X]: Held<X[Name]> }
  : X;

/** What `get` gives for an object: the values of its properties by name, and so on down, with a value of the type `any`
 * and a list as they are. A function has no value. */
type Got<S> = {
  [Name in keyof S as S[Name] extends (...input: never[]) => unknown ? never : Name]: S[Name] extends ValueProperty<"any", boolean, infer Value>
    ? Value
    : S[Name] extends readonly unknown[] ? S[Name] : S[Name] extends object ? Got<S[Name]> : S[Name];
};

/** What a place that holds a value or an object has: `get`, and `observe`, which hands `fn` what `get` gives after each
 * change there, and gives the function that ends it. */
type Watched<Value> = { get(): Promise<Value>; observe(fn: (value: Value) => void): Promise<() => Promise<void>> };

/** What a place that holds one value has: `get`, `observe`, and `set`. */
type Valued<Value> = Watched<Value> & { set(value: Value): Promise<void> };

/** A place of an env that says nothing of what it holds: every name is a place, and everything is `unknown`. */
type Open = Valued<unknown> & { schema(): Promise<Node>; call(payload?: unknown): Promise<unknown> } & { readonly [name: string]: Open };

/** A place under `proxy`, for what the env holds there: a value has `get`, `set` and `observe`, an object `get`,
 * `observe` and its names, a function `call`, and each `schema`. A value of the type `any` is a value, whatever it
 * holds, and so is a list. A name that is also one of these is both. `then` is no name of a place. */
export type Place<S> = unknown extends S ? Open : { schema(): Promise<Node> } & ([S] extends [(...input: infer In) => infer Out]
  ? { call(...input: In): Promise<Awaited<Out>> }
  : [S] extends [ValueProperty<"any", boolean, infer Value>]
    ? Valued<Value>
    : [S] extends [readonly unknown[]]
      ? Valued<S>
      : [S] extends [object]
        ? Watched<Got<S>> & { readonly [Name in Exclude<keyof S, "then">]: Place<S[Name]> }
        : Valued<S>);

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
  /** Hands `fn` what `get` gives at the path after each change there, above it or under it, and gives the function
   * that ends it. On a remote that no notice reaches, one that `envFromActions` made alone, it rejects with `unknown`. */
  observe(path: Path, fn: (value: unknown) => void): Promise<() => Promise<void>>;
  /** The env's names, each a step. The last name is what is done, at the place before it. */
  readonly proxy: Place<Held<P>>;
};

/** The other side of an env of this type, from what `open` gives, or anything else with `call`. What the env refuses
 * arrives as it is. `hear`, when it is given, is handed the function that takes each notice of the env, the path that
 * changed: `openEnv` gives it. Without it no notice comes, and `observe` rejects. */
export const envFromActions = <P = unknown>(
  env: { call(action: string, payload?: unknown): Promise<unknown> },
  hear?: (notice: (path: Path) => void) => void,
): Remote<P> => {
  // What is observed, by place under the JSON of its path: the functions that are told there, the env's answer to
  // `observe` that they wait for, whether a read is owed, and whether one runs.
  type Watch = { path: Path; told: Set<(value: unknown) => void>; started: Promise<unknown>; owed: boolean; reading: boolean };
  const watches = new Map<string, Watch>();

  // A notice owes one read to each place that it touches. A place is read once at a time, and the notices that come
  // while it is read, or together in one turn, owe one read more after it. What a read gives is handed to the
  // functions that were told there when it began and have not stopped since. A read that fails hands nothing.
  hear?.((changed) => {
    for (const watch of watches.values()) {
      if (!along(watch.path, changed)) continue;
      watch.owed = true;
      if (watch.reading) continue;
      watch.reading = true;
      queueMicrotask(async () => {
        while (watch.owed && watch.told.size > 0) {
          watch.owed = false;
          const told = [...watch.told];
          let value: unknown;
          try {
            value = await env.call("get", watch.path);
          } catch {
            continue;
          }
          for (const fn of told) if (watch.told.has(fn)) fn(value);
        }
        watch.reading = false;
      });
    }
  });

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

    // Each `observe` is one of its own, even with a `fn` that observes the place already. The first at a place starts
    // the observation, and the last one to stop ends it. What `fn` throws is the program's own: it is thrown again on
    // its own, and the read goes on to the next function.
    observe: async (path, fn) => {
      if (!hear) throw new PortalError("unknown", "this remote is not told of changes: enter the env with openEnv");
      const key = JSON.stringify(path);
      const watch: Watch = watches.get(key) ?? { path, told: new Set(), started: env.call("observe", [path]), owed: false, reading: false };
      watches.set(key, watch);
      const told = (value: unknown): void => {
        try {
          (fn as (value: unknown) => void)(value);
        } catch (thrown) {
          queueMicrotask(() => {
            throw thrown;
          });
        }
      };
      watch.told.add(told);
      try {
        await watch.started;
      } catch (thrown) {
        if (watches.get(key) === watch) watches.delete(key);
        throw thrown;
      }
      // Ends this `observe`: from the call on, its function is handed nothing more. The promise settles once the env has
      // answered the stop, when one is sent, and it never rejects.
      return async () => {
        if (!watch.told.delete(told) || watch.told.size > 0 || watches.get(key) !== watch) return;
        watches.delete(key);
        await env.call("observe", [path, true]).catch(() => {});
      };
    },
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

/** Enters an env with `portal.open`, and brings `changed` beside the program's own actions, for the env to call with
 * each notice. `entering` is what `open` takes: an id, or its options. Gives the other side, as `envFromActions` gives
 * it, with `close`, which leaves. Options whose actions name `changed` are a wrong argument: it rejects with a
 * `TypeError`. */
export const openEnv = async <P = unknown>(portal: Pick<Portal, "open">, entering: string | OpenOptions): Promise<Remote<P> & { close(): void }> => {
  const options: OpenOptions = typeof entering === "string" ? { id: entering } : entering;
  if (options.actions !== undefined && Object.hasOwn(options.actions, "changed")) throw new TypeError('"changed" is the action that openEnv brings');
  let notice: ((path: Path) => void) | undefined;
  const side = await portal.open({ ...options, actions: { ...options.actions, changed: (path: Path) => notice?.(path) } });
  return { ...envFromActions<P>(side, (heard) => void (notice = heard)), close: side.close };
};
