import { Store } from "../host/store.ts";

let clock = 0;
const everyCallASecondLater = () => (clock += 1000);
performance.now = everyCallASecondLater;

const store = new Store(process.argv[2]!);
store.insertPerson({ id: crypto.randomUUID(), name: "Ida", color: null });
store.close();
console.log(JSON.stringify({ answer: 42 }));
