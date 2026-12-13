import { MongoClient, Decimal128, type Document } from "mongodb";
import {
  groups,
  fields,
  types,
  searchText,
  type Data,
  type Transaction,
  type Placement,
  type Field,
} from "./model";
const globalMongo = globalThis as typeof globalThis & {
  salesMongo?: MongoClient;
};
export const mongo = (globalMongo.salesMongo ??= new MongoClient(
  process.env.MONGO_URL || "mongodb://localhost:27017",
  { serverSelectionTimeoutMS: 3000, connectTimeoutMS: 3000 },
));
export const mongoDb = mongo.db("sales");
export type SalesDoc = Document & {
  _id: string;
  placement: "mongo" | "both";
  version: number;
  search_text: string;
};
// All MongoDB-only and shared transaction documents are stored in this collection.
export const docs = mongoDb.collection<SalesDoc>("transactions");

// DOCUMENT STORAGE: Convert the common flat transaction into one nested MongoDB document.
// The document ID, placement and version identify the record and its replication state.
export function toDoc(
  data: Data,
  placement: Exclude<Placement, "sql">,
  version: number,
): SalesDoc {
  const out: SalesDoc = {
    _id: String(data.Transaction_ID),
    placement,
    version,
    search_text: searchText(data),
  };
  // Embed related fields in groups. Store financial decimals using Decimal128 instead of binary floats.
  for (const [g, fs] of Object.entries(groups))
    out[g] = Object.fromEntries(
      fs.map((f) => [
        f,
        data[f] != null && types[f] === "numeric"
          ? Decimal128.fromString(String(data[f]))
          : data[f],
      ]),
    );
  return out;
}

// Reverse the conversion so SQL and MongoDB results have the same shape.
// Convert Decimal128 values back into strings to preserve decimal precision.
export function fromDoc(doc: SalesDoc): Transaction {
  const data = Object.fromEntries(fields.map((f) => [f, null])) as Data;
  data.Transaction_ID = doc._id;
  for (const [g, fs] of Object.entries(groups))
    for (const f of fs) {
      const v = doc[g]?.[f];
      data[f] = v instanceof Decimal128 ? v.toString() : (v ?? null);
    }
  return { ...data, placement: doc.placement, version: doc.version };
}

// Search the document collection. The optional placement filter excludes shared replicas
// when the application combines results from both databases.
export async function searchMongo(
  q: string,
  limit: number,
  offset = 0,
  placement?: "mongo" | "both",
) {
  const filter: Document = {};
  if (q)
    filter.search_text = {
      $regex: q.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    };
  if (placement) filter.placement = placement;
  // Read the requested page and total matching record count concurrently.
  const [data, total] = await Promise.all([
    docs.find(filter).sort({ _id: 1 }).skip(offset).limit(limit).toArray(),
    docs.countDocuments(filter),
  ]);
  return { rows: data.map(fromDoc), total };
}
