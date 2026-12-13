"""Recover missing customer names and audit all blank fields in a CSV."""
import argparse
import csv
from collections import Counter, defaultdict
from pathlib import Path


def missing(value):
    return not value.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', nargs='?', default='data/transactions.csv')
    args = parser.parse_args()
    source = Path(args.source)
    cleaned = source.with_name(source.stem + '_completed.csv')
    transformations = source.with_name('transformed_data.txt')
    missing_report = source.with_name('missing_fields.txt')
    for path in (cleaned, transformations, missing_report):
        if path.exists():
            parser.error(f'Output already exists: {path}. Move or rename it first.')

    try:
        with source.open(encoding='utf-8-sig', newline='') as f:
            reader = csv.DictReader(f, strict=True)
            fields = reader.fieldnames
            required = {'Transaction_ID', 'Customer_ID', 'Customer_Name'}
            if not fields or not required.issubset(fields) or len(fields) != len(set(fields)):
                parser.error('Expected a comma-delimited CSV with unique headers, including Transaction_ID, Customer_ID and Customer_Name.')
            rows = []
            for number, row in enumerate(reader, 1):
                if None in row or any(v is None for v in row.values()):
                    parser.error(f'CSV record {number} has an unexpected number of columns.')
                rows.append(row)
    except (OSError, UnicodeError, csv.Error) as e:
        parser.error(str(e))

    # Build the lookup from original, nonempty names only.
    # Store every distinct name and its first source record for auditability.
    names = defaultdict(dict)
    for number, row in enumerate(rows, 1):
        cid = row['Customer_ID'].strip()
        name = row['Customer_Name'].strip()
        if cid and name:
            names[cid].setdefault(name, (number, row['Transaction_ID']))

    before_counts = Counter()
    after_counts = Counter()
    changes = []
    incomplete = []
    unresolved_names = Counter()
    for number, row in enumerate(rows, 1):
        before = [field for field in fields if missing(row[field])]
        if not before:
            continue
        before_counts.update(before)
        cid = row['Customer_ID'].strip()
        tid = row['Transaction_ID']
        reason = ''
        if 'Customer_Name' in before:
            candidates = names.get(cid, {})
            if cid and len(candidates) == 1:
                name, (source_number, source_tid) = next(iter(candidates.items()))
                old = row['Customer_Name']
                row['Customer_Name'] = name
                changes.append((number, tid, row['Customer_ID'], 'Customer_Name', old, name, source_number, source_tid))
                reason = 'Recovered from matching Customer_ID'
            elif not cid:
                reason = 'Missing Customer_ID'
            elif not candidates:
                reason = 'No known name for this Customer_ID'
            else:
                reason = 'Conflicting names for this Customer_ID'
            if missing(row['Customer_Name']):
                unresolved_names[reason] += 1
        after = [field for field in fields if missing(row[field])]
        after_counts.update(after)
        incomplete.append((number, tid, row['Customer_ID'], '; '.join(before), '; '.join(after), reason))

    conflicts = {cid: candidates for cid, candidates in names.items() if len(candidates) > 1}
    remaining_rows = sum(bool(item[4]) for item in incomplete)
    summary = (
        f'Source: {source}\n'
        f'Total records: {len(rows)}\n'
        f'Records with missing fields before: {len(incomplete)}\n'
        f'Records with missing fields after: {remaining_rows}\n'
        f'Missing cells before: {sum(before_counts.values())}\n'
        f'Missing cells after: {sum(after_counts.values())}\n'
        f'Customer names recovered: {len(changes)}\n'
        f'Customer names still missing: {sum(unresolved_names.values())}\n'
        f'Customer IDs with conflicting known names: {len(conflicts)}\n'
    )
    with cleaned.open('x', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    with transformations.open('x', encoding='utf-8', newline='') as f:
        f.write('DATA TRANSFORMATION REPORT\n' + summary + '\n')
        f.write('Only blank Customer_Name cells are filled, using an unambiguous exact Customer_ID match (outer whitespace ignored).\n')
        f.write('Record numbers are 1-based data records, excluding the header.\n\n')
        writer = csv.writer(f)
        writer.writerow(['Record', 'Transaction_ID', 'Customer_ID', 'Field', 'Old_Value', 'New_Value', 'Evidence_Record', 'Evidence_Transaction_ID'])
        writer.writerows(changes)
    with missing_report.open('x', encoding='utf-8', newline='') as f:
        f.write('MISSING FIELD REPORT\n' + summary + '\n')
        f.write('Only empty or whitespace-only cells count as missing. Optional blanks may be legitimate.\n')
        f.write('Record numbers are 1-based data records, excluding the header.\n\n')
        writer = csv.writer(f)
        f.write('MISSING CELLS BY FIELD\n')
        writer.writerow(['Field', 'Before', 'After'])
        for field in fields:
            writer.writerow([field, before_counts[field], after_counts[field]])
        f.write('\nUNRESOLVED CUSTOMER NAMES BY REASON\n')
        writer.writerow(['Reason', 'Count'])
        writer.writerows(sorted(unresolved_names.items()))
        f.write('\nRECORDS WITH ORIGINALLY MISSING FIELDS\n')
        writer.writerow(['Record', 'Transaction_ID', 'Customer_ID', 'Missing_Before', 'Missing_After', 'Customer_Name_Outcome'])
        writer.writerows(incomplete)
        f.write('\nCUSTOMER IDs WITH CONFLICTING NAMES\n')
        writer.writerow(['Customer_ID', 'Known_Name', 'Evidence_Record', 'Evidence_Transaction_ID'])
        for cid, candidates in sorted(conflicts.items()):
            for name, (number, tid) in sorted(candidates.items()):
                writer.writerow([cid, name, number, tid])
    print(summary, end='')
    print(f'Completed CSV: {cleaned}\nTransformation report: {transformations}\nMissing fields report: {missing_report}\nOriginal CSV unchanged.')


if __name__ == '__main__':
    main()
