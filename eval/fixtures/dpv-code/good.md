---
course: Data Preparation and Visualization (DSEB66A)
module: 3
title: Combining Datasets
time: 1.5 h
sources: [L2 s14-20, N2, N4 Parts C and I, P2 §5 A2 §9 E1 §13, PDSH ch18-19, PDA §8.2]
tested_on: [pandas 2.3.3, pandas 3.0.6]
tags: [dpv, course, module, pandas, merge]
---

# M03: Combining Datasets

← [[M02 - Loading and Diagnosing Data|M02]] | [[00 - Course Map]] | Next → [[M04 - Aggregation and Reshaping|M04]]

> [!abstract] Module at a glance
> **Lessons:** 3.1 Stacking with `concat` · 3.2 Database-style `merge` and join types · 3.3 Validating a merge (with the US-states case study)
> **Sources:** Lesson 2 slides 14–20 [L2], lecture notebook 2 [N2], Project 1 Parts C and I [N4], Project 2 brief [P2], *PDSH* ch18–19, *PDA* §8.2.
> **Threshold concept:** *index alignment* (from [[M01 - Pandas Foundations|M01]]) **scaled up**. `concat` aligns on the axis you are *not* stacking along; `merge` aligns rows by **key values**. Both silently create NaN, or silently multiply rows, when keys don't match the way you assumed.

```python
import numpy as np
import pandas as pd
```

---

## Lesson 3.1: Stacking with `concat`

### 1. Learning objectives
- Stack DataFrames vertically (`axis=0`) or side by side (`axis=1`) with `pd.concat`.
- Control the result with `join`, `ignore_index`, `keys` and `verify_integrity`.
- Harmonize column names and add a source variable *before* stacking.

### 2. Why this matters
Real data arrives in pieces: one file per year [N4 Part C; P2 §5], one sheet per branch, one export per month. Stacking them is the first step of every multi-period analysis. Project 2's year-on-year comparison starts with `concat` of the 2018 and 2019 files [P2 §13].

### 3. Core explanation

**Signature [L2 s14; PDSH ch18; PDA Table 8-3]:**
```text
pd.concat(objs, axis=0, join='outer', ignore_index=False, keys=None, names=None, verify_integrity=False)
```

| Argument | Meaning |
|---|---|
| `objs` | a list (or dict) of Series/DataFrames, e.g. `[df1, df2]` |
| `axis` | `0`/`'index'` stacks **rows** (default); `1`/`'columns'` places side by side |
| `join` | what to do with the **other** axis: `'outer'` = union (default, gaps become NaN), `'inner'` = intersection (drop non-shared) |
| `ignore_index` | discard the old index and number rows 0..n−1 |
| `keys` | label each piece, creating a MultiIndex (`x`, `y`) [L2 s15] |
| `verify_integrity` | raise an error if the result has duplicate index labels |

**How it aligns.** Stacking rows (`axis=0`) lines up **columns by name**. Columns that exist in only one piece are kept with NaN elsewhere (`outer`) or dropped (`inner`) [L2 s14]. Stacking columns (`axis=1`) lines up **rows by index label**. This is M01's alignment rule again.

**The index is preserved, even if it repeats [PDSH ch18].** Two files read from disk both start at 0, so the stacked result has labels 0, 1, … twice. Then `.loc[0]` returns *two* rows. Fix with `ignore_index=True` [L2 s15; N4 Task C2], or detect with `verify_integrity=True`.

**`append` is gone.** [L2 s16] and PDSH ch18 show `df1.append(df2)`.

> [!warning] ⚠ Source problem [L2 s16; PDSH ch18]
> 1. `DataFrame.append` was **removed in pandas 2.0** (`AttributeError`, verified on 2.3.3 and 3.0.6). Use `pd.concat([df1, df2])`.
> 2. The slide equates `df1.append(df2)` with `pd.concat([df1, df2], ignore_index=True)`. That's wrong: `append` *kept* the index, so its true equivalent is `pd.concat([df1, df2])`. The slide's example only looks equivalent because df1's labels (1, 2) and df2's (3, 4) happen not to overlap.
> 3. The slide's signature also lists `join_axes=None` [L2 s14], removed in pandas 1.0. To force the other axis, use `.reindex(columns=...)` after concatenating.

**Efficiency [PDSH ch18].** Each concatenation copies data. If you have many pieces (e.g. 12 monthly files), collect them in a **list** and call `pd.concat` once. Don't concatenate inside a loop.

**Harmonize first [P2 §5 A2].** Before stacking two years: make the column names identical (`rename`), keep only the shared analysis variables, and **add a `Year` column** to each piece so you still know where each row came from.

### 4. Worked examples

**Example 1 (source) [L2 s14 practice]: outer vs inner, and the index.**

```python
df1 = pd.DataFrame([["a", 1], ["b", 2]], columns=["letter", "number"])
df2 = pd.DataFrame([["c", 3, "cat"], ["d", 4, "dog"]], columns=["letter", "number", "animal"])

print(pd.concat([df1, df2]))                       # outer: 'animal' kept, NaN for a, b; index 0,1,0,1
print(pd.concat([df1, df2], join="inner"))         # inner: only shared columns letter, number
print(pd.concat([df1, df2], ignore_index=True))    # index renumbered 0..3
```

```
  letter  number animal          letter  number          letter  number animal
0      a       1    NaN       0      a       1       0      a       1    NaN
1      b       2    NaN       1      b       2       1      b       2    NaN
0      c       3    cat       0      c       3       2      c       3    cat
1      d       4    dog       1      d       4       3      d       4    dog
```

Step by step:
1. Columns were matched by **name**: `letter` and `number` exist in both; `animal` only in df2.
2. With `outer`, `animal` survives and rows a, b get NaN. With `inner`, `animal` is dropped.
3. The index repeats (0, 1, 0, 1) until `ignore_index=True` renumbers it.

**Example 2 (source) [L2 s15]: keys and integrity.**

```python
x = pd.DataFrame({"A": ["A0", "A1"], "B": ["B0", "B1"]})
y = pd.DataFrame({"A": ["A2", "A3"], "B": ["B2", "B3"]})
print(pd.concat([x, y], keys=["x", "y"]))         # MultiIndex: (x,0), (x,1), (y,0), (y,1)

try:
    pd.concat([x, y], verify_integrity=True)
except ValueError as e:
    print("ValueError:", e)                       # Indexes have overlapping values: [0, 1]
```

`keys` is the "keep a source label" option. `pd.concat([df18, df19], keys=[2018, 2019], names=["Year", None])` gives you a `Year` index level without adding a column by hand. The MultiIndex is explained in [[M04 - Aggregation and Reshaping|M04]].

**Example 3 (source task, stand-in data) [N4 Tasks C1–C2; P2 §5 A2]: two periods into one table.** Project 1's two files are not in the course repository, so we split the lecturer's OnlineRetail into a Jan–Mar and an Apr–Jun file and reset their indexes, which is exactly what two separately loaded CSVs look like [Added context: stand-in data].

```python
retail = pd.read_csv("https://raw.githubusercontent.com/ntlong-NEU/DSEB65A-DataPre-Visual/"
                     "refs/heads/main/Data/OnlineRetail.csv")
retail["InvoiceDate"] = pd.to_datetime(retail["InvoiceDate"], format="%Y-%m-%d %H:%M:%S")
q1 = retail[retail["InvoiceDate"] < "2011-04-01"].reset_index(drop=True)    # like file 1
q2 = retail[retail["InvoiceDate"] >= "2011-04-01"].reset_index(drop=True)   # like file 2
print(len(q1), len(q2))                                     # 99602 103820

stacked = pd.concat([q1.assign(Period="Q1"), q2.assign(Period="Q2")])
print(len(stacked), stacked.index.is_unique)                # 203422 False  <- labels 0.. appear twice
stacked = pd.concat([q1.assign(Period="Q1"), q2.assign(Period="Q2")], ignore_index=True)
print(stacked.index.is_unique, stacked["Period"].value_counts().to_dict())  # True {'Q2': 103820, 'Q1': 99602}

# Task C1: transaction lines by country, compared across periods (M01 alignment)
c1, c2 = q1["Country"].value_counts(), q2["Country"].value_counts()
only_one = (c2 - c1)[(c2 - c1).isna()].index.tolist()
print(only_one)   # ['Brazil', 'European Community', 'Lebanon', 'Malta', 'Saudi Arabia', 'USA', ...]
```

Interpretation: the stacked table has 99,602 + 103,820 = 203,422 rows, a check you should always do. Eight countries appear in only one quarter, so plain subtraction gives NaN for them. `c2.sub(c1, fill_value=0)` treats "absent" as "zero lines", which is right for transaction counts (no orders really means zero). `.assign(Period=...)` adds the source label before stacking [P2 §5 A2].

### 5. Visual aid

```
axis=0 (stack rows)                    axis=1 (side by side)
┌────────────┐                         ┌──────┐┌──────┐
│ df1        │  columns matched        │ df1  ││ df2  │  rows matched
├────────────┤  by NAME                │      ││      │  by INDEX label
│ df2        │                         └──────┘└──────┘
└────────────┘
join='outer' → union of the other axis (NaN-filled); join='inner' → intersection
```

### 6. Common misconceptions and pitfalls
- *"concat renumbers rows."* It doesn't, unless `ignore_index=True`. Repeated labels break `.loc`.
- *"concat matches columns by position."* By **name**. A column called `Customer ID` in one year and `CustomerID` in the other gives **two** half-empty columns. Harmonize names first [P2 §5 A2].
- *"`df.append` still works."* Removed in pandas 2.0.
- *"Concatenating in a loop is fine."* Each call copies everything, so build a list and concat once [PDSH ch18].

### 7. Check your understanding
1. Two monthly files both have columns `[order_id, amount]`, but March also has `voucher`. What does `pd.concat([feb, mar])` contain, and what changes with `join='inner'`?
2. Why is `ignore_index=True` useful after reading two CSVs?
3. What is the modern replacement for `df1.append(df2)`, exactly?

### 8. Key takeaways
- `pd.concat([...])` stacks rows (`axis=0`) or columns (`axis=1`); the other axis is aligned by label [L2 s14].
- `join='outer'` keeps everything (NaN gaps); `'inner'` keeps the shared part [L2 s14].
- `ignore_index=True` renumbers; `keys=` records the source; `verify_integrity=True` checks for duplicates [L2 s15; PDSH ch18].
- Harmonize names and add a source column before stacking [P2 §5 A2].

### 9. Sources
[L2 s14–s16]; [N4 Tasks C1–C2]; [P2 §5 A2, §13]; [PDSH ch18]; [PDA §8.2, Table 8-3]. Stand-in split of OnlineRetail and the `append` equivalence correction: [Added context], verified by running.

---

## Lesson 3.2: Database-style `merge` and join types

### 1. Learning objectives
- Join two tables on key columns with `pd.merge`, choosing `on` / `left_on`+`right_on` / `left_index`+`right_index`.
- Predict the rows produced by `inner`, `left`, `right` and `outer` joins.
- Recognise one-to-one, many-to-one and many-to-many relationships and predict their row counts.

### 2. Why this matters
Concatenation adds more of the *same kind* of record. Merging adds *new information about* each record: product descriptions to transactions [N4 Part I], industry names to enterprises via the VSIC lookup [P2 §9 E1], full state names and areas to population counts [L2 s20]. It's the operation behind the M00 "slow-shipping complainers" question.

### 3. Core explanation

**What `merge` does [L2 s18; PDSH ch19].** `pd.merge(left, right, ...)` implements SQL-style joins. For every pair of rows whose **key values are equal**, it outputs one combined row. The keys come from:
- `on='col'`: a column with the same name in both tables (if omitted, pandas uses **all** shared column names; PDA advises naming the key explicitly);
- `left_on='a', right_on='b'`: different names (you'll get both columns; drop one);
- `left_index=True` / `right_index=True`: use the index as the key. `df.join(other)` is shorthand for an index-based **left** join [PDSH ch19; PDA §8.2].

`merge` normally **discards the index** (except in index-based merges) [PDSH ch19].

**`how`: which unmatched keys survive [L2 s18; PDA Table 8-1].**

| `how=` | keeps keys found in… | unmatched side filled with |
|---|---|---|
| `'inner'` (default) | **both** tables (intersection) | n/a (unmatched rows dropped) |
| `'left'` | the left table | NaN in right's columns |
| `'right'` | the right table | NaN in left's columns |
| `'outer'` | **either** table (union) | NaN on the missing side |

The slide's Venn diagram also shows "left join (if NULL)": rows in the left with **no** match, called an **anti-join**. pandas has no `how=` for it; use `indicator=True` and keep `_merge == 'left_only'` [PDA Table 8-2; Added context naming].

**Relationship types [L2 s18–19; PDSH ch19].** The type depends on how often each key value appears on each side:
- **one-to-one**: each key appears at most once on both sides; output ≤ max(rows).
- **many-to-one**: duplicates on one side only (e.g. many transactions per product); output = left rows (for a left join, if every key matches at most one right row).
- **many-to-many**: duplicates on both sides. Every left row with key $k$ pairs with every right row with key $k$, a **Cartesian product** within each key [PDA §8.2]:
$$\text{rows}(k) = n_L(k) \times n_R(k), \qquad \text{rows}_{\text{inner}} = \sum_{k \in K_L \cap K_R} n_L(k)\,n_R(k).$$

**Overlapping column names** that aren't keys get suffixes `_x`, `_y`. Set meaningful ones, e.g. `suffixes=('_2018', '_2019')` [PDSH ch19; PDA Table 8-2].

### 4. Worked examples

**Example 1 (source) [L2 s18–19; PDSH ch19]: the three relationship types.**

```python
df1 = pd.DataFrame({"employee": ["Bob", "Jake", "Lisa", "Sue"],
                    "group": ["Accounting", "Engineering", "Engineering", "HR"]})
df2 = pd.DataFrame({"employee": ["Lisa", "Bob", "Jake", "Sue"],
                    "hire_date": [2004, 2008, 2012, 2014]})
df3 = pd.merge(df1, df2)                    # one-to-one on the shared column 'employee'
print(df3)

df4 = pd.DataFrame({"group": ["Accounting", "Engineering", "HR"],
                    "supervisor": ["Carly", "Guido", "Steve"]})
print(pd.merge(df3, df4))                   # many-to-one: Engineering's supervisor repeats

df5 = pd.DataFrame({"group": ["Accounting", "Accounting", "Engineering", "Engineering", "HR", "HR"],
                    "skills": ["math", "spreadsheets", "coding", "linux", "spreadsheets", "organization"]})
mm = pd.merge(df1, df5)                     # many-to-many on 'group'
print(len(mm))                              # 8
```

Row count for the many-to-many, using the formula: Accounting 1×2 + Engineering 2×2 + HR 1×2 = 2 + 4 + 2 = **8** ✓.
Note in the one-to-one case that `df2` lists employees in a different order (Lisa first). `merge` matches by **value**, not position, so Bob still gets 2008.

**Example 2 (source) [PDSH ch19]: the four `how` options on one pair.**

```python
food = pd.DataFrame({"name": ["Peter", "Paul", "Mary"], "food": ["fish", "beans", "bread"]})
drink = pd.DataFrame({"name": ["Mary", "Joseph"], "drink": ["wine", "beer"]})
for how in ["inner", "left", "right", "outer"]:
    print(how, pd.merge(food, drink, on="name", how=how)["name"].tolist())
# inner ['Mary'] | left ['Peter', 'Paul', 'Mary'] | right ['Mary', 'Joseph'] | outer ['Joseph', 'Mary', 'Paul', 'Peter']

anti = pd.merge(food, drink, on="name", how="left", indicator=True)
print(anti.loc[anti["_merge"] == "left_only", "name"].tolist())   # ['Peter', 'Paul']: ate but didn't drink
```

**Example 3 (source pattern) [N2; L2 s18 `left_on`/`right_on`].** The US-states files name the key differently: `state/region` in the population table, `abbreviation` in the lookup:

```python
pop = pd.read_csv("https://raw.githubusercontent.com/jakevdp/data-USstates/master/state-population.csv")
abbrevs = pd.read_csv("https://raw.githubusercontent.com/jakevdp/data-USstates/master/state-abbrevs.csv")
df01 = pd.merge(pop, abbrevs, left_on="state/region", right_on="abbreviation", how="inner")
print(pop.shape, df01.shape)        # (2544, 4) (2448, 6)  <- 96 rows disappeared!
```

Both key columns are kept (`state/region` and `abbreviation`). And an inner join quietly dropped 96 rows. Lesson 3.3 finds out why.

### 5. Visual aid

```
LEFT                RIGHT              inner  left   right  outer
key  a              key  b             ─────  ─────  ─────  ─────
 k1  ·               k1  ·              k1     k1     k1     k1
 k2  ·               k3  ·                     k2            k2
                                                      k3     k3
```

| Relationship | Duplicated keys in… | Output rows (inner) |
|---|---|---|
| one-to-one | neither | ≤ min side |
| many-to-one | one side | = rows of the "many" side that match |
| many-to-many | both | $\sum_k n_L(k)\,n_R(k)$, can explode |

### 6. Common misconceptions and pitfalls
- *"merge keeps my index."* It usually resets it. Use `left_index`/`right_index` or `join` if the index is the key.
- *"Not specifying `on` is fine."* pandas joins on **every** shared column name. If both tables happen to have a `date` or `name` column, it becomes part of the key silently [PDA §8.2]. [N2]'s `pd.merge(df01, areas)` works only because `state` is the sole shared column.
- *"A left join never changes the number of left rows."* It **adds** rows when a key matches several right rows (many-to-many). See Lesson 3.3.
- *"inner is the safe default."* It silently drops non-matching rows. Use `outer` with `indicator=True` first to *see* what doesn't match.

### 7. Check your understanding
4. Left keys `[a, a, b, c, d]`, right keys `[a, a, b, e]`. How many rows for inner, left, right, outer?
5. When should you use `left_on`/`right_on` instead of `on`?
6. How do you find customers in a customer list who never placed an order?

### 8. Key takeaways
- `merge` joins on key **values**; `how` decides which unmatched keys survive [L2 s18].
- one-to-one / many-to-one / many-to-many depend on key duplication; many-to-many multiplies rows [L2 s19; PDSH ch19].
- Name keys explicitly (`on=`, `left_on`/`right_on`) and set meaningful `suffixes` [PDA §8.2].
- Anti-join = `indicator=True` + `_merge == 'left_only'`.

### 9. Sources
[L2 s18–s20]; [N2]; [PDSH ch19]; [PDA §8.2, Tables 8-1, 8-2]. The row-count formula, the anti-join name and the warning about implicit keys in [N2]: [Added context], verified by running.

---

