import argparse
import csv
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description='Remove duplicate transaction IDs, preserving the original CSV.')
    parser.add_argument('source', nargs='?', default='data/transactions.csv')
    args = parser.parse_args()
    source = Path(args.source)
    cleaned = source.with_name(source.stem + '_cleaned.csv')
    report = source.with_name('removed_duplicates.txt')
    if cleaned.exists() or report.exists():
        parser.error('Output already exists. Rename or move the existing cleaned CSV and report first.')
    with source.open(encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        fields = reader.fieldnames
        if not fields or 'Transaction_ID' not in fields:
            parser.error('CSV must have a Transaction_ID column and use commas as delimiters.')
        seen = {}
        retained = []
        removed = []
        identical = conflicting = 0
        for number, row in enumerate(reader, 1):
            if None in row or any(v is None for v in row.values()):
                parser.error(f'CSV record {number} has an unexpected number of columns.')
            key = row['Transaction_ID'].strip()
            if not key:
                parser.error(f'CSV record {number} has a missing Transaction_ID; original unchanged.')
            if key not in seen:
                seen[key] = (number, row)
                retained.append(row)
                continue
            first_number, first = seen[key]
            differences = [field for field in fields if row[field] != first[field]]
            kind = 'CONFLICTING' if differences else 'IDENTICAL'
            if differences:
                conflicting += 1
            else:
                identical += 1
            removed.append((number, first_number, key, kind, differences, row))
    summary = (f'Original records: {len(retained) + len(removed)}\n'
               f'Unique IDs retained: {len(retained)}\n'
               f'Duplicate IDs (distinct): {len({item[2] for item in removed})}\n'
               f'Removed records: {len(removed)}\n'
               f'Identical to first record: {identical}\n'
               f'Conflicting with first record: {conflicting}\n')
    with cleaned.open('x', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(retained)
    with report.open('x', encoding='utf-8', newline='') as f:
        f.write('DUPLICATE TRANSACTION REPORT\n')
        f.write(f'Source: {source}\nRule: keep first occurrence of each trimmed Transaction_ID.\n')
        f.write('Record numbers exclude the CSV header.\n' + summary + '\n')
        writer = csv.writer(f)
        writer.writerow(['Removed_Record', 'Retained_Record', 'Duplicate_Type', 'Differing_Fields', *fields])
        for number, first_number, key, kind, differences, row in removed:
            writer.writerow([number, first_number, kind, '; '.join(differences), *(row[field] for field in fields)])
    print(summary, end='')
    print(f'Cleaned CSV: {cleaned}\nDuplicate report: {report}\nOriginal CSV unchanged.')


if __name__ == '__main__':
    main()
