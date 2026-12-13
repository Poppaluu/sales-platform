export const fields = [
  "Transaction_ID",
  "Order_ID",
  "Customer_ID",
  "Customer_Name",
  "Customer_Age",
  "Customer_Gender",
  "Customer_Segment",
  "Order_Date",
  "Order_Time",
  "Sales_Channel",
  "Store_ID",
  "Store_Name",
  "Country",
  "Region",
  "City",
  "Product_ID",
  "Product_Name",
  "Product_Category",
  "Product_Subcategory",
  "Quantity",
  "Unit_Price",
  "Discount_Percentage",
  "Sales_Amount",
  "Cost_Amount",
  "Profit",
  "Payment_Method",
  "Order_Status",
  "Shipping_Method",
  "Delivery_Days",
  "Return_Flag",
  "Return_Reason",
  "Sales_Representative",
  "Promotion_Code",
  "Customer_Rating",
  "Inventory_Level",
  "Order_Year",
] as const;
export type Field = (typeof fields)[number];
// Transaction and entity membership are immutable through the transaction editor.
// Customer names can only be corrected through the customer-wide operation.
export type EditableField = Exclude<
  Field,
  "Transaction_ID" | "Order_ID" | "Customer_ID" | "Customer_Name"
>;
export function isEditableField(field: string): field is EditableField {
  return (
    field !== "Transaction_ID" &&
    field !== "Order_ID" &&
    field !== "Customer_ID" &&
    field !== "Customer_Name" &&
    fields.includes(field as Field)
  );
}
export type Value = string | number | null;
export type Placement = "sql" | "mongo" | "both";
export type Data = Record<Field, Value>;
export type Transaction = Data & { placement: Placement; version: number };
export const groups = {
  order: [
    "Order_ID",
    "Order_Date",
    "Order_Time",
    "Sales_Channel",
    "Order_Status",
    "Payment_Method",
    "Shipping_Method",
    "Order_Year",
  ],
  customer: [
    "Customer_ID",
    "Customer_Name",
    "Customer_Age",
    "Customer_Gender",
    "Customer_Segment",
  ],
  store: ["Store_ID", "Store_Name", "Country", "Region", "City"],
  product: [
    "Product_ID",
    "Product_Name",
    "Product_Category",
    "Product_Subcategory",
  ],
  financial: [
    "Quantity",
    "Unit_Price",
    "Discount_Percentage",
    "Sales_Amount",
    "Cost_Amount",
    "Profit",
  ],
  fulfillment: [
    "Delivery_Days",
    "Return_Flag",
    "Return_Reason",
    "Sales_Representative",
    "Promotion_Code",
    "Customer_Rating",
    "Inventory_Level",
  ],
} as const;
export const types: Record<Field, string> = {
  Transaction_ID: "text",
  Order_ID: "text",
  Order_Date: "date",
  Order_Time: "time",
  Sales_Channel: "text",
  Order_Status: "text",
  Payment_Method: "text",
  Shipping_Method: "text",
  Order_Year: "integer",
  Customer_ID: "text",
  Customer_Name: "text",
  Customer_Age: "integer",
  Customer_Gender: "text",
  Customer_Segment: "text",
  Store_ID: "text",
  Store_Name: "text",
  Country: "text",
  Region: "text",
  City: "text",
  Product_ID: "text",
  Product_Name: "text",
  Product_Category: "text",
  Product_Subcategory: "text",
  Quantity: "integer",
  Unit_Price: "numeric",
  Discount_Percentage: "numeric",
  Sales_Amount: "numeric",
  Cost_Amount: "numeric",
  Profit: "numeric",
  Delivery_Days: "integer",
  Return_Flag: "text",
  Return_Reason: "text",
  Sales_Representative: "text",
  Promotion_Code: "text",
  Customer_Rating: "numeric",
  Inventory_Level: "integer",
};
export const dimensions = ["order", "customer", "store", "product"] as const;
export const localFields = [...groups.financial, ...groups.fulfillment];
export function parseData(input: Record<string, unknown>): Data {
  const out = {} as Data;
  for (const f of fields) {
    const v = input[f];
    const s = v == null ? "" : String(v).trim();
    if (!s) {
      out[f] = null;
      continue;
    }
    if (types[f] === "integer") {
      const n = Number(s);
      if (
        !/^[+-]?\d+(?:\.0+)?$/.test(s) ||
        !Number.isInteger(n) ||
        n < -2147483648 ||
        n > 2147483647
      )
        throw Error(`${f}: invalid integer ${s}`);
      out[f] = n;
    } else if (types[f] === "numeric") {
      if (
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) ||
        !Number.isFinite(Number(s))
      )
        throw Error(`${f}: invalid decimal ${s}`);
      out[f] = s;
    } else if (types[f] === "date") {
      const d = new Date(s + "T00:00:00Z");
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
        !Number.isFinite(d.getTime()) ||
        d.toISOString().slice(0, 10) !== s
      )
        throw Error(`${f}: expected YYYY-MM-DD`);
      out[f] = s;
    } else if (types[f] === "time") {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?$/.test(s))
        throw Error(`${f}: expected HH:MM:SS`);
      out[f] = s;
    } else out[f] = s;
  }
  if (!out.Transaction_ID) throw Error("Transaction_ID is required");
  return out;
}
export function split<T>(rows: T[]) {
  const n = Math.floor(rows.length / 3);
  return {
    sql: rows.slice(0, n),
    mongo: rows.slice(n, 2 * n),
    both: rows.slice(2 * n),
  };
}
export function mergeRows(sql: Transaction[], mongo: Transaction[]) {
  const byId = new Map<string, Transaction>();
  for (const row of mongo) byId.set(String(row.Transaction_ID), row);
  for (const row of sql) byId.set(String(row.Transaction_ID), row);
  return [...byId.values()].sort((a, b) =>
    String(a.Transaction_ID) < String(b.Transaction_ID)
      ? -1
      : String(a.Transaction_ID) > String(b.Transaction_ID)
        ? 1
        : 0,
  );
}
export function searchText(row: Data) {
  return fields
    .map((f) => row[f] ?? "")
    .join(" ")
    .toLowerCase();
}
