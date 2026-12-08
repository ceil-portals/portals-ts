// Copyright (c) 2026 ceil.dev
// SPDX-License-Identifier: MIT

// What the types refuse. The compiler checks this file, and nothing runs it: each line under `@ts-expect-error` is one
// refusal, and the compiler fails on such a line when the error it expects is not there.

import { createPortal } from "../../core/src/index.ts";
import { createLocalEther } from "../../ether/src/index.ts";
import { createAny, createArray, createBoolean, createCustom, createEnv, createFunction, createNumber, createObject, createString, envFromActions, openEnv, type Node } from "../src/index.ts";

const env = createEnv({
  id: "types",
  properties: {
    count: createNumber({ value: 1, writable: true }),
    note: createString(),
    lit: createBoolean(),
    uptime: createNumber({ get: () => 3 }),
    limits: createObject({ low: createNumber(), high: createNumber() }),
    reset: createFunction({ call: () => {} }),
  },
});

// The env is what `expose` takes, as it is.
createPortal({ ether: createLocalEther() }).expose(env);

// ── store ──

// @ts-expect-error a name that is not a property's does not compile
env.store.wrong;
// @ts-expect-error a value that `get` gives is not kept, so it is not in the store
env.store.uptime;
// @ts-expect-error a function has no value, so it is not in the store
env.store.reset;
// @ts-expect-error a number is not a text
env.store.count = "many";
// @ts-expect-error a text is not a number
env.store.note = 5;
// @ts-expect-error a boolean is true or false
env.store.lit = 1;
// @ts-expect-error an object is not assigned as a whole: its values are
env.store.limits = { low: 0, high: 1 };
// @ts-expect-error the names of an object are checked too
env.store.limits.middle;

// ── the makers ──

// @ts-expect-error a first value is of the value's type
createNumber({ value: "18" });
// @ts-expect-error a value that `get` gives is not kept, so it has no first value
createNumber({ value: 1, get: () => 1 });
// @ts-expect-error `get` gives a value of the value's type
createString({ get: () => 5 });
// @ts-expect-error `set` takes a value of the value's type
createNumber({ set: (text: string) => {} });
// @ts-expect-error `set` refuses by throwing: it gives nothing, and true or false is no answer
createNumber({ set: (degrees) => degrees > 0 });
// @ts-expect-error a number has no `call`
createNumber({ call: () => 1 });
// @ts-expect-error a property is made by a maker
createEnv({ id: "wrong", properties: { celsius: 18 } });

// ── functions ──

// @ts-expect-error `call` gets what the input says: a number here
createFunction({ input: createNumber(), call: (text: string) => {} });
// @ts-expect-error `call` gets one object with the names of the input
createFunction({ input: { low: createNumber(), high: createNumber() }, call: ({ middle }) => {} });
// @ts-expect-error `call` gives what the output says: a number here
createFunction({ output: createNumber(), call: () => "warm" });
// @ts-expect-error a function with no input takes nothing
createFunction({ call: (degrees: number) => {} });
// @ts-expect-error a function with no output gives nothing
createFunction({ call: () => 5 });
// @ts-expect-error what a function takes by name is values: an object of properties is not one
createFunction({ input: createObject({ low: createNumber() }), call: () => {} });
// @ts-expect-error what a function takes by name is values, not functions
createFunction({ input: { reset: createFunction({ call: () => {} }) }, call: () => {} });
// @ts-expect-error what a function gives is one value
createFunction({ output: { low: createNumber() }, call: () => ({ low: 1 }) });
// @ts-expect-error a function has no `writable`
createFunction({ writable: true, call: () => {} });

// ── the actions, called by the program itself ──

// @ts-expect-error a path is a list of texts
env.actions.get(["limits", 5]);
// @ts-expect-error `set` takes a path and a value
env.actions.set([["count"]]);

// ── the other side: what `open` gives, through `envFromActions` ──

const properties = {
  target: createNumber({ value: 21, writable: true }),
  lit: createBoolean(),
  uptime: createNumber({ get: () => 3 }),
  limits: createObject({ low: createNumber(), high: createNumber() }),
  words: createObject({ get: createNumber(), set: createNumber({ writable: true }), then: createString() }),
  nudge: createFunction({ input: createNumber(), output: createNumber(), call: (degrees) => degrees }),
  stock: createFunction({ input: { celsius: createNumber(), label: createString() }, call: () => {} }),
  reset: createFunction({ call: () => {} }),
};
const far = await createPortal({ ether: createLocalEther() }).open("types");

// By the makers' object: the right uses compile, and give what the env holds.
const made = envFromActions<typeof properties>(far);
const target: number = await made.proxy.target.get();
const lit: boolean = await made.proxy.lit.get();
const uptime: number = await made.proxy.uptime.get(); // whether a value can be set is the env's to say
const high: number = await made.proxy.limits.high.get();
const limits: { low: number; high: number } = await made.proxy.limits.get();
const everything: { target: number; lit: boolean; uptime: number; limits: { low: number; high: number } } = await made.proxy.get();
const words: { get: number; set: number; then: string } = await made.proxy.words.get();
const word: number = await made.proxy.words.get.get(); // a property called `get`
const nudged: number = await made.proxy.nudge.call(2);
const stocked: void = await made.proxy.stock.call({ celsius: -20, label: "fish" });
const reset: void = await made.proxy.reset.call();
const node: Node = await made.proxy.limits.high.schema();
const kept: [void, void, void] = [await made.proxy.target.set(25), await made.proxy.words.set.set(5), await made.proxy.uptime.set(1)];
const first: [Node, Node, unknown, void, unknown] = [await made.schema(), await made.schema(["target"]), await made.get(), await made.set(["target"], 25), await made.call(["nudge"], 2)];

// @ts-expect-error a name that the env does not hold
made.proxy.wrong;
// @ts-expect-error a name inside an object is checked too
made.proxy.limits.middle;
// @ts-expect-error a value of another type
made.proxy.target.set("warm");
// @ts-expect-error what is read is of the value's type: a number, not a text
const text: string = await made.proxy.target.get();
// @ts-expect-error and what a function gives, of its output's type
const given: string = await made.proxy.nudge.call(2);
// @ts-expect-error an object is not set as a whole: its values are
made.proxy.limits.set({ low: 1, high: 2 });
// @ts-expect-error a place is not called: what is done is the last name
made.proxy.target(25);
// @ts-expect-error a function neither: it is called with `call`
made.proxy.nudge(2);
// @ts-expect-error a function is called with what it takes: a number here
made.proxy.nudge.call("2");
// @ts-expect-error what it takes by name: every name
made.proxy.stock.call({ celsius: -20 });
// @ts-expect-error a function that takes nothing is called with nothing
made.proxy.reset.call(1);
// @ts-expect-error a function has no value
made.proxy.nudge.get();
// @ts-expect-error and none is in what `get` gives
(await made.proxy.get()).nudge;
// @ts-expect-error `then` is no name of a place: the list reaches it, `made.get(["words", "then"])`
made.proxy.words.then;

// By a shape written by hand: the same.
const shaped = envFromActions<{ target: number; limits: { low: number; high: number }; nudge(degrees: number): number }>(far);
const shapedHigh: number = await shaped.proxy.limits.high.get();
const shapedAll: { target: number; limits: { low: number; high: number } } = await shaped.proxy.get();
const shapedNudged: number = await shaped.proxy.nudge.call(2);
await shaped.proxy.target.set(25);

// @ts-expect-error a name that the env does not hold
shaped.proxy.wrong;
// @ts-expect-error a value of another type
shaped.proxy.limits.high.set("warm");
// @ts-expect-error an object is not set as a whole
shaped.proxy.limits.set({ low: 1, high: 2 });
// @ts-expect-error a place is not called
shaped.proxy.target(25);
// @ts-expect-error a function is called with what it takes
shaped.proxy.nudge.call("2");

// By nothing: any name is taken, and everything is `unknown`.
const open = envFromActions(far);
const anything: unknown = await open.proxy.any.name.get();
const called: unknown = await open.proxy.any.name.call(2);
const all: unknown = await open.proxy.get();
const openNode: Node = await open.proxy.any.schema();
await open.proxy.any.name.set(1);

// @ts-expect-error what is read is `unknown`
const number: number = await open.proxy.target.get();
// @ts-expect-error a place is not called
open.proxy.target(25);

// ── the type `any`: of the type that its maker is given, and `unknown` when it is given none ──

type Book = { title: string; year: number };
const loose = {
  shelf: createAny<Book[]>({ value: [], writable: true }),
  blob: createAny(),
  latest: createFunction({ input: createAny<Book[]>(), output: createAny<Book>(), call: (books) => books[books.length - 1] }),
};
const library = createEnv({ id: "library", properties: loose });

// The store and `call` have the type that the maker is given, and a value of the type `any` is assigned whole.
const books: Book[] = library.store.shelf;
library.store.shelf = [{ title: "Dune", year: 1965 }];
const blob: unknown = library.store.blob;

// So does the other side, where it is one value, whatever it holds.
const near = envFromActions<typeof loose>(far);
const shelved: Book[] = await near.proxy.shelf.get();
await near.proxy.shelf.set([{ title: "Ubik", year: 1969 }]);
const newest: Book = await near.proxy.latest.call([{ title: "Ubik", year: 1969 }]);
const held: { shelf: Book[]; blob: unknown } = await near.proxy.get();
const shelfNode: Node = await near.proxy.shelf.schema();

// @ts-expect-error with no type given, the value is `unknown`
const count: number = library.store.blob;
// @ts-expect-error a value of the type that the maker is given: a list of books, not one book
library.store.shelf = { title: "Dune", year: 1965 };
// @ts-expect-error a path does not go into a value of the type `any`
near.proxy.shelf.length;

// ── arrays: a list of what `of` takes ──

const shelfProperties = {
  books: createArray({ of: { title: createString(), year: createNumber() }, writable: true }),
  scores: createArray({ of: createNumber(), value: [1, 2] }),
  grid: createArray({ of: createArray({ of: createNumber() }) }),
  titles: createFunction({
    input: createArray({ of: { title: createString(), year: createNumber() } }),
    output: createArray({ of: createString() }),
    call: (books) => books.map((book) => book.title),
  }),
  pick: createFunction({ input: { scores: createArray({ of: createNumber() }), at: createNumber() }, output: createNumber(), call: ({ scores, at }) => scores[at] }),
};
const shelf = createEnv({ id: "shelf", properties: shelfProperties });

// The store and `call` have the type of a list of what `of` takes. An array is assigned whole, or changed in place.
const shelfBooks: { title: string; year: number }[] = shelf.store.books;
shelf.store.books = [{ title: "Dune", year: 1965 }];
shelf.store.books.push({ title: "Ubik", year: 1969 });
const shelfScores: number[] = shelf.store.scores;
const shelfGrid: number[][] = shelf.store.grid;
const picked: number | Promise<number> = shelfProperties.pick.call({ scores: [1, 2], at: 0 });

// @ts-expect-error an element is what `of` takes: each of the names
shelf.store.books = [{ title: "Dune" }];
// @ts-expect-error a list of numbers holds no text
shelf.store.scores = ["1"];
// @ts-expect-error an array is a list, not one element
shelf.store.scores = 1;
// @ts-expect-error the first value is a list of what `of` takes
createArray({ of: createNumber(), value: ["1"] });
// @ts-expect-error `of` is given
createArray({ value: [] });
// @ts-expect-error `of` is a value maker or values by name: an object of properties is not one
createArray({ of: createObject({ low: createNumber() }) });
// @ts-expect-error nor is a function
createArray({ of: createFunction({ call: () => {} }) });
// @ts-expect-error `set` takes the whole list
createArray({ of: createNumber(), set: (number: number) => {} });
// @ts-expect-error `get` gives the whole list
createArray({ of: createNumber(), get: () => 1 });
// @ts-expect-error a value that `get` gives is not kept, so it has no first value
createArray({ of: createNumber(), value: [1], get: () => [1] });
// @ts-expect-error `call` gets a list of what `of` takes
createFunction({ input: createArray({ of: createNumber() }), call: (texts: string[]) => {} });
// @ts-expect-error `call` gives a list of what `of` takes
createFunction({ output: createArray({ of: createString() }), call: () => [1] });

// On the other side an array is one value, with no names under it.
const nearShelf = envFromActions<typeof shelfProperties>(far);
const remoteBooks: { title: string; year: number }[] = await nearShelf.proxy.books.get();
await nearShelf.proxy.books.set([{ title: "Dune", year: 1965 }]);
const remoteGrid: number[][] = await nearShelf.proxy.grid.get();
const titled: string[] = await nearShelf.proxy.titles.call([{ title: "Dune", year: 1965 }]);
const shelfAll: { books: { title: string; year: number }[]; scores: number[]; grid: number[][] } = await nearShelf.proxy.get();
const booksNode: Node = await nearShelf.proxy.books.schema();

// @ts-expect-error a path does not go into an array
nearShelf.proxy.books.length;
// @ts-expect-error nor into one of its elements
nearShelf.proxy.books[0];
// @ts-expect-error a list of books, not one book
nearShelf.proxy.books.set({ title: "Dune", year: 1965 });
// @ts-expect-error a function is called with what it takes: a list here
nearShelf.proxy.titles.call({ title: "Dune", year: 1965 });
// @ts-expect-error and gives what it gives: a list of texts
const titledOne: string = await nearShelf.proxy.titles.call([]);

// In a shape written by hand, an array type is a value too.
const handShelf = envFromActions<{ books: Book[]; count: number }>(far);
const handBooks: Book[] = await handShelf.proxy.books.get();
await handShelf.proxy.books.set([{ title: "Ubik", year: 1969 }]);
const handAll: { books: Book[]; count: number } = await handShelf.proxy.get();

// @ts-expect-error no names under it
handShelf.proxy.books.length;
// @ts-expect-error a list of books
handShelf.proxy.books.set([1]);

// ── observe: at a value and at an object, with what `get` gives there, and the function that ends it ──

const watching = await openEnv<typeof properties>(createPortal({ ether: createLocalEther() }), "types");
const stopTarget: () => Promise<void> = await watching.proxy.target.observe((degrees: number) => {});
await watching.proxy.limits.observe((range: { low: number; high: number }) => {});
await watching.proxy.limits.high.observe((degrees) => {
  const handed: number = degrees;
});
await watching.proxy.observe((values) => {
  const handed: { target: number; lit: boolean; uptime: number; limits: { low: number; high: number } } = values;
});
await watching.observe(["limits"], (value: unknown) => {});
await nearShelf.proxy.books.observe((list: { title: string; year: number }[]) => {});
await handShelf.proxy.books.observe((list: Book[]) => {});
await stopTarget();
watching.close();

// @ts-expect-error a function has no value to observe
watching.proxy.nudge.observe(() => {});
// @ts-expect-error `fn` is handed what `get` gives: a number here
watching.proxy.target.observe((degrees: string) => {});
// @ts-expect-error and the values of an object here
watching.proxy.limits.observe((range: number) => {});
// @ts-expect-error and no function among the values of the env
watching.proxy.observe((values) => values.nudge);
// @ts-expect-error what `observe` gives is the function that ends it, not a value
const stopped: number = await watching.proxy.target.observe(() => {});
// @ts-expect-error `openEnv` enters with what `open` takes: an id, or its options
openEnv(createPortal({ ether: createLocalEther() }), 5);

// ── a type of the program's own: typed by the type parameter, as a value of the type `any` is ──

type Card = { title: string; lines: string[] };
const deskProperties = {
  card: createCustom<Card>({ type: "card", value: { title: "Hall", lines: [] }, writable: true }),
  color: createCustom({ type: "color" }),
  show: createFunction({ input: createCustom<Card>({ type: "card" }), output: createCustom<string>({ type: "color" }), call: (card) => card.title }),
};
const desk = createEnv({ id: "desk", properties: deskProperties });
const deskCard: Card = desk.store.card;
desk.store.card = { title: "Hall", lines: ["18 °C"] };
const deskColor: unknown = desk.store.color;
const nearDesk = envFromActions<typeof deskProperties>(far);
const remoteCard: Card = await nearDesk.proxy.card.get();
await nearDesk.proxy.card.set({ title: "Hall", lines: [] });
const deskShown: string = await nearDesk.proxy.show.call({ title: "Hall", lines: [] });

// @ts-expect-error the word of the type has to be given
createCustom({ value: 1 });
// @ts-expect-error and it is a text
createCustom({ type: 5 });
// @ts-expect-error a value of the type that the maker is given
desk.store.card = { title: "Hall" };
// @ts-expect-error a path does not go into it
nearDesk.proxy.card.title;
// @ts-expect-error the type parameter types the first value too
createCustom<Card>({ type: "card", value: "a card" });
