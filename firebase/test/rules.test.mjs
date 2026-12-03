// Testy reguł Firestore na emulatorze: npm test (w folderze firebase/test).
import { after, before, beforeEach, describe, test } from "node:test";
import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  Bytes,
  Timestamp,
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

// Administrator = uid wpisany w regułach (isAdmin).
const OWNER = { uid: "82qeJdUO8qbzhniNK6bE6xUEovW2", email: "owner@x.pl" };
const MEMBER = { uid: "member", email: "member@x.pl" };
const NEW = { uid: "newbie", email: "newbie@x.pl" };
const OUTSIDER = { uid: "outsider", email: "outsider@x.pl" };

// Konto anonimowe (każdy założy je kluczem API z APK; mają je urządzenia HomeAutomation w RTDB).
const ANON = { uid: "anon", anonymous: true };

let env;
const db = (u) =>
  env
    .authenticatedContext(u.uid, u.anonymous ? { firebase: { sign_in_provider: "anonymous" } } : { email: u.email })
    .firestore();

const inDays = (d) => Timestamp.fromMillis(Date.now() + d * 86400000);

before(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8181").split(":");
  env = await initializeTestEnvironment({
    projectId: "demo-sklep",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8"), host, port: +port },
  });
});

after(async () => env?.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const f = ctx.firestore();
    await setDoc(doc(f, "groups/g1"), {
      name: "Rodzina",
      ownerId: OWNER.uid,
      members: [OWNER.uid, MEMBER.uid],
      memberEmails: { [OWNER.uid]: OWNER.email, [MEMBER.uid]: MEMBER.email },
      trustedSigners: [],
    });
    await setDoc(doc(f, "groups/g2"), {
      name: "Inna",
      ownerId: OUTSIDER.uid,
      members: [OUTSIDER.uid],
      memberEmails: { [OUTSIDER.uid]: OUTSIDER.email },
    });
    await setDoc(doc(f, "groups/g1/apps/a1"), {
      name: "Zakupy",
      packageName: "pl.grekot.zakupy",
      repo: "grekot/T_rex_3",
      tagPrefix: "zakupy-v",
    });
    await setDoc(doc(f, "invites/GOODCODE"), {
      groupId: "g1", groupName: "Rodzina", createdBy: OWNER.uid, expiresAt: inDays(7),
    });
    await setDoc(doc(f, "invites/OLDCODE1"), {
      groupId: "g1", groupName: "Rodzina", createdBy: OWNER.uid, expiresAt: inDays(-1),
    });
    await setDoc(doc(f, "invites/OTHERG22"), {
      groupId: "g2", groupName: "Inna", createdBy: OUTSIDER.uid, expiresAt: inDays(7),
    });
  });
});

const join = (u, gid, code) =>
  updateDoc(doc(db(u), `groups/${gid}`), {
    members: arrayUnion(u.uid),
    [`memberEmails.${u.uid}`]: u.email,
    lastInvite: code,
    updatedAt: serverTimestamp(),
  });

describe("grupy", () => {
  test("członek czyta, obcy nie", async () => {
    await assertSucceeds(getDoc(doc(db(MEMBER), "groups/g1")));
    await assertFails(getDoc(doc(db(OUTSIDER), "groups/g1")));
  });

  test("zapytanie o moje grupy", async () => {
    const snap = await assertSucceeds(
      getDocs(query(collection(db(MEMBER), "groups"), where("members", "array-contains", MEMBER.uid))),
    );
    if (snap.size !== 1) throw new Error("oczekiwano 1 grupy, jest " + snap.size);
  });

  test("grupy zakłada tylko administrator, jako właściciel i jedyny członek", async () => {
    const adm = { name: "Nowa", memberEmails: { [OWNER.uid]: OWNER.email } };
    await assertSucceeds(setDoc(doc(db(OWNER), "groups/n1"), { ...adm, ownerId: OWNER.uid, members: [OWNER.uid] }));
    await assertFails(
      setDoc(doc(db(OWNER), "groups/n2"), { ...adm, ownerId: OWNER.uid, members: [OWNER.uid, MEMBER.uid] }),
    );
    const base = { name: "Moja", memberEmails: { [NEW.uid]: NEW.email } };
    await assertFails(setDoc(doc(db(NEW), "groups/n3"), { ...base, ownerId: NEW.uid, members: [NEW.uid] }));
    await assertFails(setDoc(doc(db(NEW), "groups/n4"), { ...base, ownerId: OWNER.uid, members: [NEW.uid] }));
  });

  test("nie-administrator nie zarządza nawet grupą, której jest właścicielem", async () => {
    // g2 należy do OUTSIDER (np. grupa sprzed zmiany reguł)
    await assertFails(updateDoc(doc(db(OUTSIDER), "groups/g2"), { name: "Zmieniona" }));
    await assertFails(
      setDoc(doc(db(OUTSIDER), "groups/g2/apps/x"), { name: "X", packageName: "pl.x.y", repo: "a/b" }),
    );
    await assertFails(
      setDoc(doc(db(OUTSIDER), "invites/ZZZZZZZZ"), {
        groupId: "g2", groupName: "Inna", createdBy: OUTSIDER.uid, expiresAt: inDays(7),
      }),
    );
    await assertFails(deleteDoc(doc(db(OUTSIDER), "groups/g2")));
    await assertSucceeds(getDoc(doc(db(OUTSIDER), "groups/g2")));
  });

  test("właściciel dodaje i usuwa osoby, członek nie", async () => {
    await assertSucceeds(
      updateDoc(doc(db(OWNER), "groups/g1"), { members: arrayUnion(NEW.uid), [`memberEmails.${NEW.uid}`]: NEW.email }),
    );
    await assertFails(
      updateDoc(doc(db(MEMBER), "groups/g1"), { members: arrayUnion(OUTSIDER.uid) }),
    );
    await assertSucceeds(
      updateDoc(doc(db(OWNER), "groups/g1"), { members: arrayRemove(NEW.uid), [`memberEmails.${NEW.uid}`]: deleteField() }),
    );
  });

  test("właściciel nie może zniknąć z grupy ani oddać jej przez pole ownerId", async () => {
    await assertFails(updateDoc(doc(db(OWNER), "groups/g1"), { members: arrayRemove(OWNER.uid) }));
    await assertFails(updateDoc(doc(db(OWNER), "groups/g1"), { ownerId: MEMBER.uid }));
  });

  test("członek nie zmienia grupy i nie wychodzi sam (usuwa go administrator)", async () => {
    await assertFails(updateDoc(doc(db(MEMBER), "groups/g1"), { name: "Moja" }));
    await assertFails(
      updateDoc(doc(db(MEMBER), "groups/g1"), {
        members: arrayRemove(MEMBER.uid), [`memberEmails.${MEMBER.uid}`]: deleteField(), updatedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      updateDoc(doc(db(OWNER), "groups/g1"), {
        members: arrayRemove(MEMBER.uid), [`memberEmails.${MEMBER.uid}`]: deleteField(), updatedAt: serverTimestamp(),
      }),
    );
  });

  test("członek nie zmienia zaufanych kluczy", async () => {
    await assertFails(updateDoc(doc(db(MEMBER), "groups/g1"), { trustedSigners: ["ab"] }));
    await assertSucceeds(updateDoc(doc(db(OWNER), "groups/g1"), { trustedSigners: arrayUnion("ab") }));
  });
});

describe("zaproszenia", () => {
  test("dołączenie ważnym kodem", async () => {
    await assertSucceeds(join(NEW, "g1", "GOODCODE"));
    await assertSucceeds(getDoc(doc(db(NEW), "groups/g1")));
  });

  test("wygasły kod, kod innej grupy, brak kodu", async () => {
    await assertFails(join(NEW, "g1", "OLDCODE1"));
    await assertFails(join(NEW, "g1", "OTHERG22"));
    await assertFails(join(NEW, "g1", "NIEMATAK"));
  });

  test("przy dołączeniu nie można zmienić nazwy ani wpisać cudzego e-maila", async () => {
    await assertFails(
      updateDoc(doc(db(NEW), "groups/g1"), {
        members: arrayUnion(NEW.uid), [`memberEmails.${NEW.uid}`]: NEW.email, lastInvite: "GOODCODE", name: "X",
      }),
    );
    await assertFails(
      updateDoc(doc(db(NEW), "groups/g1"), {
        members: arrayUnion(NEW.uid), [`memberEmails.${NEW.uid}`]: "ktos@x.pl", lastInvite: "GOODCODE",
      }),
    );
    await assertFails(
      updateDoc(doc(db(NEW), "groups/g1"), {
        members: arrayUnion(NEW.uid, OUTSIDER.uid), [`memberEmails.${NEW.uid}`]: NEW.email, lastInvite: "GOODCODE",
      }),
    );
  });

  test("tworzy tylko właściciel grupy, ważność do 31 dni", async () => {
    const inv = (u, gid, d) => ({ groupId: gid, groupName: "x", createdBy: u.uid, expiresAt: inDays(d) });
    await assertSucceeds(setDoc(doc(db(OWNER), "invites/ABCDEFGH"), inv(OWNER, "g1", 7)));
    await assertFails(setDoc(doc(db(MEMBER), "invites/ABCDEFGJ"), inv(MEMBER, "g1", 7)));
    await assertFails(setDoc(doc(db(OWNER), "invites/ABCDEFGK"), inv(OWNER, "g1", 60)));
    await assertFails(setDoc(doc(db(OWNER), "invites/ABC"), inv(OWNER, "g1", 7)));
  });

  test("odczyt pojedynczego kodu tak, przeglądanie cudzych nie", async () => {
    await assertSucceeds(getDoc(doc(db(NEW), "invites/GOODCODE")));
    await assertFails(getDocs(collection(db(NEW), "invites")));
    await assertSucceeds(getDocs(query(collection(db(OWNER), "invites"), where("createdBy", "==", OWNER.uid))));
  });

  test("usuwa twórca", async () => {
    await assertFails(deleteDoc(doc(db(MEMBER), "invites/GOODCODE")));
    await assertSucceeds(deleteDoc(doc(db(OWNER), "invites/GOODCODE")));
  });
});

describe("aplikacje", () => {
  const app = { name: "Powrót", packageName: "pl.grekot.powrot", repo: "grekot/T_rex_3" };

  test("członek czyta, obcy nie", async () => {
    await assertSucceeds(getDocs(collection(db(MEMBER), "groups/g1/apps")));
    await assertFails(getDocs(collection(db(OUTSIDER), "groups/g1/apps")));
  });

  test("zapisuje tylko właściciel, z poprawnymi polami", async () => {
    await assertSucceeds(setDoc(doc(db(OWNER), "groups/g1/apps/a2"), app));
    await assertFails(setDoc(doc(db(MEMBER), "groups/g1/apps/a3"), app));
    await assertFails(setDoc(doc(db(OWNER), "groups/g1/apps/a4"), { ...app, repo: "https://evil" }));
    await assertFails(setDoc(doc(db(OWNER), "groups/g1/apps/a5"), { ...app, packageName: "zly pakiet" }));
    await assertFails(deleteDoc(doc(db(MEMBER), "groups/g1/apps/a1")));
    await assertSucceeds(deleteDoc(doc(db(OWNER), "groups/g1/apps/a1")));
  });
});

describe("kto ma którą wersję", () => {
  const rep = (u) => ({ uid: u.uid, email: u.email, packageName: "pl.grekot.zakupy", versionName: "1.0.0", versionCode: 3 });

  test("członek zapisuje swój wpis, nie cudzy", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), `groups/g1/installs/${MEMBER.uid}_pl.grekot.zakupy`), rep(MEMBER)));
    await assertFails(setDoc(doc(db(MEMBER), `groups/g1/installs/${OWNER.uid}_pl.grekot.zakupy`), rep(OWNER)));
    await assertFails(setDoc(doc(db(OUTSIDER), `groups/g1/installs/${OUTSIDER.uid}_pl.grekot.zakupy`), rep(OUTSIDER)));
  });

  test("właściciel widzi wszystkie, członek tylko swoje", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `groups/g1/installs/${OWNER.uid}_pl.grekot.zakupy`), rep(OWNER));
    });
    await assertSucceeds(getDocs(collection(db(OWNER), "groups/g1/installs")));
    await assertFails(getDocs(collection(db(MEMBER), "groups/g1/installs")));
    await assertFails(getDoc(doc(db(MEMBER), `groups/g1/installs/${OWNER.uid}_pl.grekot.zakupy`)));
  });
});

describe("biblioteka i lista kont (tylko administrator)", () => {
  const lib = { name: "Zakupy", packageName: "pl.grekot.zakupy", repo: "grekot/T_rex_3", tagPrefix: "zakupy-v" };

  test("biblioteka: administrator czyta i zapisuje, inni nie", async () => {
    await assertSucceeds(setDoc(doc(db(OWNER), "library/pl.grekot.zakupy"), lib));
    await assertSucceeds(getDocs(collection(db(OWNER), "library")));
    await assertFails(getDocs(collection(db(MEMBER), "library")));
    await assertFails(getDoc(doc(db(MEMBER), "library/pl.grekot.zakupy")));
    await assertFails(setDoc(doc(db(MEMBER), "library/pl.x.y"), { ...lib, packageName: "pl.x.y" }));
    await assertFails(setDoc(doc(db(OWNER), "library/inna.nazwa"), lib)); // id = pakiet
    await assertSucceeds(deleteDoc(doc(db(OWNER), "library/pl.grekot.zakupy")));
  });

  test("lista kont: administrator tak, inni tylko pojedynczy wpis", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `emails/${MEMBER.email}`), { uid: MEMBER.uid, email: MEMBER.email });
    });
    await assertSucceeds(getDocs(collection(db(OWNER), "emails")));
    await assertFails(getDocs(collection(db(MEMBER), "emails")));
    await assertSucceeds(getDoc(doc(db(NEW), `emails/${MEMBER.email}`)));
  });
});

describe("Zakupy i Powrót bez zmian", () => {
  test("własna lista i książka adresowa", async () => {
    await assertSucceeds(
      setDoc(doc(db(MEMBER), "lists/l1"), {
        name: "Biedronka", ownerId: MEMBER.uid, members: [MEMBER.uid], memberEmails: { [MEMBER.uid]: MEMBER.email },
      }),
    );
    await assertFails(getDoc(doc(db(OUTSIDER), "lists/l1")));
    await assertSucceeds(setDoc(doc(db(MEMBER), `emails/${MEMBER.email}`), { uid: MEMBER.uid, email: MEMBER.email }));
    await assertFails(setDoc(doc(db(MEMBER), `emails/${OUTSIDER.email}`), { uid: MEMBER.uid, email: OUTSIDER.email }));
  });
});

describe("Na szczycie (korona/{uid})", () => {
  const climbs = {
    climbs: { rysy: { d: "2024-07-15", gps: true } },
    custom: { c1: { name: "Gęsia Szyja", lat: 49.26, lon: 20.08, d: "2025-06-01", gps: false } },
    updatedAt: serverTimestamp(),
    v: 1,
  };

  test("właściciel zapisuje i czyta swój dokument, inni nie", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`), climbs));
    await assertSucceeds(getDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`)));
    await assertSucceeds(updateDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`), { "climbs.babia": { d: "2025-01-02", gps: false } }));
    await assertFails(getDoc(doc(db(OUTSIDER), `korona/${MEMBER.uid}`)));
    await assertFails(setDoc(doc(db(OUTSIDER), `korona/${MEMBER.uid}`), climbs));
    await assertFails(getDocs(collection(db(OUTSIDER), "korona")));
    await assertFails(deleteDoc(doc(db(OUTSIDER), `korona/${MEMBER.uid}`)));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`)));
  });

  test("climbs i custom muszą być mapami", async () => {
    await assertFails(setDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`), { ...climbs, climbs: ["rysy"] }));
    await assertFails(setDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`), { ...climbs, custom: "x" }));
    await assertSucceeds(setDoc(doc(db(MEMBER), `korona/${MEMBER.uid}`), { climbs: {}, custom: {}, v: 1.0 }));
  });
});

describe("Waga (waga/{uid})", () => {
  const weights = {
    e: { "2026-10-23": { w: 823, t: 1761200000000 }, "2026-10-22": { w: 0, t: 1761100000000 } },
    goal: 780,
    updatedAt: serverTimestamp(),
    v: 1,
  };

  test("właściciel zapisuje i czyta swój dokument, inni nie", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), weights));
    await assertSucceeds(getDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`)));
    // telefon: set z merge zmienia jeden dzień
    await assertSucceeds(
      setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { e: { "2026-10-24": { w: 821, t: 1 } }, v: 1 }, { merge: true })
    );
    await assertSucceeds(updateDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { goal: deleteField() }));
    await assertFails(getDoc(doc(db(OUTSIDER), `waga/${MEMBER.uid}`)));
    await assertFails(setDoc(doc(db(OUTSIDER), `waga/${MEMBER.uid}`), weights));
    await assertFails(getDocs(collection(db(OUTSIDER), "waga")));
    await assertFails(deleteDoc(doc(db(OUTSIDER), `waga/${MEMBER.uid}`)));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`)));
  });

  test("e musi być mapą, goal i v liczbami", async () => {
    await assertFails(setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { ...weights, e: [823] }));
    await assertFails(setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { ...weights, goal: "78" }));
    await assertFails(setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { ...weights, v: "1" }));
    await assertSucceeds(setDoc(doc(db(MEMBER), `waga/${MEMBER.uid}`), { e: {}, v: 1 }));
  });
});

describe("Zdjęcia (archiwum/{uid})", () => {
  const index = { v: 1, count: 1, items: '[{"id":"3f9a0c1d2e4b","t":1404390000000,"c":"Nad morzem","s":8}]', updatedAt: serverTimestamp() };
  const jpeg = (n) => Bytes.fromUint8Array(new Uint8Array(n).fill(7));
  const photo = (n = 1000) => ({ jpeg: jpeg(n), t: 1404390000000 });
  const photoPath = (u) => `archiwum/${u.uid}/zdjecia/3f9a0c1d2e4b`;

  test("właściciel wgrywa spis i zdjęcia, czyta je i usuwa; inni nic", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`), index));
    await assertSucceeds(setDoc(doc(db(MEMBER), photoPath(MEMBER)), photo()));
    await assertSucceeds(getDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`)));
    await assertSucceeds(getDoc(doc(db(MEMBER), photoPath(MEMBER))));
    await assertSucceeds(getDocs(collection(db(MEMBER), `archiwum/${MEMBER.uid}/zdjecia`)));
    await assertFails(getDoc(doc(db(OUTSIDER), `archiwum/${MEMBER.uid}`)));
    await assertFails(getDoc(doc(db(OUTSIDER), photoPath(MEMBER))));
    await assertFails(getDocs(collection(db(OUTSIDER), `archiwum/${MEMBER.uid}/zdjecia`)));
    await assertFails(getDocs(collection(db(OUTSIDER), "archiwum")));
    await assertFails(setDoc(doc(db(OUTSIDER), photoPath(MEMBER)), photo()));
    await assertFails(setDoc(doc(db(OUTSIDER), `archiwum/${MEMBER.uid}`), index));
    await assertFails(deleteDoc(doc(db(OUTSIDER), photoPath(MEMBER))));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), photoPath(MEMBER))));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`)));
  });

  test("spis: items tekstem, v liczbą; zdjęcie: jpeg bajtami do 300 KB", async () => {
    await assertFails(setDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`), { ...index, items: [] }));
    await assertFails(setDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`), { ...index, v: "1" }));
    await assertFails(setDoc(doc(db(MEMBER), `archiwum/${MEMBER.uid}`), { v: 1 }));
    await assertFails(setDoc(doc(db(MEMBER), photoPath(MEMBER)), { jpeg: "abc", t: 1 }));
    await assertFails(setDoc(doc(db(MEMBER), photoPath(MEMBER)), photo(0)));
    await assertFails(setDoc(doc(db(MEMBER), photoPath(MEMBER)), photo(307201)));
    await assertFails(setDoc(doc(db(MEMBER), photoPath(MEMBER)), { ...photo(), t: "dziś" }));
    await assertSucceeds(setDoc(doc(db(MEMBER), photoPath(MEMBER)), photo(307200)));
  });

  test("konto anonimowe nie zakłada archiwum", async () => {
    await assertFails(setDoc(doc(db(ANON), `archiwum/${ANON.uid}`), index));
    await assertFails(setDoc(doc(db(ANON), photoPath(ANON)), photo()));
  });
});

describe("MapyChodzone (trasy/{id})", () => {
  const trasa = (u, extra = {}) => ({
    v: 1,
    nazwa: "Rabka → Turbacz",
    region: "wyspowy-gorce",
    tryb: "szlakami",
    powrot: false,
    unikajStromych: false,
    punkty: [
      { x: 19.96, y: 49.6, r: "start", n: "Rabka-Zdrój" },
      { x: 20.11, y: 49.54, r: "cel" },
    ],
    slad: "_p~iF~ps|U_ulLnnqC",
    trudnyTeren: {},
    uwagi: [],
    azymuty: [],
    dlugosc: 12400,
    podejscia: 850,
    zejscia: 120,
    ownerId: u.uid,
    members: [u.uid],
    memberEmails: { [u.uid]: u.email },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    t: 1764300000000,
    ...extra,
  });

  test("właściciel zapisuje, czyta, zmienia i usuwa; obcy nic", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), "trasy/t1"), trasa(MEMBER)));
    await assertSucceeds(getDoc(doc(db(MEMBER), "trasy/t1")));
    await assertSucceeds(getDocs(query(collection(db(MEMBER), "trasy"), where("members", "array-contains", MEMBER.uid))));
    await assertSucceeds(updateDoc(doc(db(MEMBER), "trasy/t1"), { nazwa: "Turbacz", updatedAt: serverTimestamp() }));
    await assertFails(getDoc(doc(db(OUTSIDER), "trasy/t1")));
    await assertFails(getDocs(collection(db(OUTSIDER), "trasy")));
    await assertFails(updateDoc(doc(db(OUTSIDER), "trasy/t1"), { nazwa: "Moja" }));
    await assertFails(deleteDoc(doc(db(OUTSIDER), "trasy/t1")));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), "trasy/t1")));
  });

  test("nie założy trasy na cudze konto ani z obcymi osobami", async () => {
    await assertFails(setDoc(doc(db(OUTSIDER), "trasy/t2"), trasa(MEMBER)));
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t2"), trasa(MEMBER, { members: [MEMBER.uid, OUTSIDER.uid] })));
  });

  test("pola trasy: nazwa, punkty, ślad", async () => {
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER, { nazwa: "" })));
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER, { nazwa: "x".repeat(101) })));
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER, { punkty: [{ x: 1, y: 2, r: "start" }] })));
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER, { slad: [1, 2] })));
    await assertFails(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER, { v: "1" })));
    await assertSucceeds(setDoc(doc(db(MEMBER), "trasy/t3"), trasa(MEMBER)));
    await assertFails(updateDoc(doc(db(MEMBER), "trasy/t3"), { slad: 5 }));
  });

  test("udostępniona trasa: znajomy czyta i może się wypisać, właściciela nie usunie", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), "trasy/t4"), trasa(MEMBER)));
    await assertSucceeds(
      updateDoc(doc(db(MEMBER), "trasy/t4"), { members: arrayUnion(NEW.uid), [`memberEmails.${NEW.uid}`]: NEW.email })
    );
    await assertSucceeds(getDoc(doc(db(NEW), "trasy/t4")));
    await assertFails(updateDoc(doc(db(NEW), "trasy/t4"), { members: arrayRemove(MEMBER.uid) }));
    await assertFails(deleteDoc(doc(db(NEW), "trasy/t4")));
    await assertSucceeds(updateDoc(doc(db(NEW), "trasy/t4"), { members: arrayRemove(NEW.uid) }));
    await assertFails(getDoc(doc(db(NEW), "trasy/t4")));
  });
});

describe("MapyChodzone (miejsca/{id})", () => {
  const miejsce = (u, extra = {}) => ({
    v: 1,
    nazwa: "Parking pod Turbaczem",
    rodzaj: "parking",
    notatka: "płatny 20 zł",
    lat: 49.5428,
    lon: 20.1114,
    t: 1764300000000,
    ownerId: u.uid,
    members: [u.uid],
    memberEmails: { [u.uid]: u.email },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...extra,
  });

  test("właściciel zapisuje, czyta swoje, zmienia i usuwa; obcy nic", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), "miejsca/m1"), miejsce(MEMBER)));
    await assertSucceeds(getDoc(doc(db(MEMBER), "miejsca/m1")));
    await assertSucceeds(
      getDocs(query(collection(db(MEMBER), "miejsca"), where("members", "array-contains", MEMBER.uid)))
    );
    await assertSucceeds(
      updateDoc(doc(db(MEMBER), "miejsca/m1"), {
        nazwa: "Parking Koninki", rodzaj: "inne", notatka: "", t: 1764300001000, updatedAt: serverTimestamp(),
      })
    );
    await assertFails(getDoc(doc(db(OUTSIDER), "miejsca/m1")));
    await assertFails(getDocs(collection(db(OUTSIDER), "miejsca")));
    await assertFails(updateDoc(doc(db(OUTSIDER), "miejsca/m1"), { nazwa: "Moje" }));
    await assertFails(deleteDoc(doc(db(OUTSIDER), "miejsca/m1")));
    await assertSucceeds(deleteDoc(doc(db(MEMBER), "miejsca/m1")));
  });

  test("nie założy miejsca na cudze konto ani z obcymi osobami", async () => {
    await assertFails(setDoc(doc(db(OUTSIDER), "miejsca/m2"), miejsce(MEMBER)));
    await assertFails(setDoc(doc(db(MEMBER), "miejsca/m2"), miejsce(MEMBER, { members: [MEMBER.uid, OUTSIDER.uid] })));
  });

  test("pola miejsca: nazwa, rodzaj, notatka, położenie, czas", async () => {
    const zle = [
      { nazwa: "" },
      { nazwa: "x".repeat(101) },
      { rodzaj: 3 },
      { rodzaj: "x".repeat(21) },
      { notatka: "x".repeat(2001) },
      { notatka: null },
      { lat: 91 },
      { lon: -181 },
      { lat: "49.5" },
      { t: "teraz" },
      { v: "1" },
    ];
    for (const z of zle) await assertFails(setDoc(doc(db(MEMBER), "miejsca/m3"), miejsce(MEMBER, z)));
    await assertSucceeds(setDoc(doc(db(MEMBER), "miejsca/m3"), miejsce(MEMBER, { notatka: "x".repeat(2000) })));
    await assertFails(updateDoc(doc(db(MEMBER), "miejsca/m3"), { lat: 100 }));
    await assertFails(updateDoc(doc(db(MEMBER), "miejsca/m3"), { ownerId: OUTSIDER.uid }));
  });

  test("udostępnione: osoba widzi i może wyjść, ale nie usuwa właściciela ani miejsca", async () => {
    await assertSucceeds(setDoc(doc(db(MEMBER), "miejsca/m4"), miejsce(MEMBER)));
    await assertSucceeds(
      updateDoc(doc(db(MEMBER), "miejsca/m4"), { members: arrayUnion(NEW.uid), [`memberEmails.${NEW.uid}`]: NEW.email })
    );
    await assertSucceeds(getDoc(doc(db(NEW), "miejsca/m4")));
    await assertFails(updateDoc(doc(db(NEW), "miejsca/m4"), { members: arrayRemove(MEMBER.uid) }));
    await assertFails(deleteDoc(doc(db(NEW), "miejsca/m4")));
    await assertSucceeds(updateDoc(doc(db(NEW), "miejsca/m4"), { members: arrayRemove(NEW.uid) }));
    await assertFails(getDoc(doc(db(NEW), "miejsca/m4")));
  });
});

describe("konto anonimowe (PRZEGLAD.md #6)", () => {
  test("nie sprawdzi, czy e-mail ma konto, i nie zapisze swojego", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `emails/${MEMBER.email}`), { uid: MEMBER.uid, email: MEMBER.email });
    });
    await assertFails(getDoc(doc(db(ANON), `emails/${MEMBER.email}`)));
    await assertFails(setDoc(doc(db(ANON), "emails/anon@x.pl"), { uid: ANON.uid, email: "anon@x.pl" }));
    await assertSucceeds(getDoc(doc(db(NEW), `emails/${MEMBER.email}`)));
  });

  test("nie czyta zaproszeń i nie dołącza do grupy", async () => {
    await assertFails(getDoc(doc(db(ANON), "invites/GOODCODE")));
    await assertFails(
      updateDoc(doc(db(ANON), "groups/g1"), {
        members: arrayUnion(ANON.uid),
        [`memberEmails.${ANON.uid}`]: "anon@x.pl",
        lastInvite: "GOODCODE",
      })
    );
  });

  test("nie zakłada własnych dokumentów (listy, miejsca, korona, waga)", async () => {
    await assertFails(setDoc(doc(db(ANON), "lists/la"), { name: "X", ownerId: ANON.uid, members: [ANON.uid] }));
    await assertFails(
      setDoc(doc(db(ANON), "places/pa"), { name: "Auto", lat: 50, lon: 20, ownerId: ANON.uid, members: [ANON.uid] })
    );
    await assertFails(setDoc(doc(db(ANON), `korona/${ANON.uid}`), { climbs: {}, v: 1 }));
    await assertFails(setDoc(doc(db(ANON), `waga/${ANON.uid}`), { e: {}, v: 1 }));
    await assertFails(
      setDoc(doc(db(ANON), "trasy/ta"), {
        v: 1, nazwa: "X", region: "tatry", punkty: [{}, {}], slad: "", ownerId: ANON.uid, members: [ANON.uid],
      })
    );
    await assertFails(
      setDoc(doc(db(ANON), "miejsca/ma"), {
        v: 1, nazwa: "X", rodzaj: "inne", notatka: "", lat: 50, lon: 20, t: 1, ownerId: ANON.uid, members: [ANON.uid],
      })
    );
    await assertFails(getDoc(doc(db(ANON), "groups/g1")));
  });
});
