---
title: Exploring Code Smells with 5W1H
description: "Six questions, What, Why, When, Where, Who and How, applied to 23 code smells: how to spot them, why they hurt, and how to refactor them."
pubDate: 2026-06-07
tags: [code-smells, refactoring, code-review]
series: code-smells
seriesOrder: 1
---

This series gives developers a systematic way not only to *spot* code smells, but to *understand* why they appear and what damage they do, and to *fix* them with concrete refactorings. By the end you will have a framework you can use in everyday development and in code review.

## The method

Every code smell gets its own post, and every post follows the same **5W1H** structure:

- **What**: the definition and the symptoms
- **Why**: the causes and the cost
- **When**: the warning signs and the right moment to act
- **Where**: the places it usually hides
- **Who**: the mindset and team culture behind it
- **How**: the refactorings that remove it

## Who it is for

1. **Junior developers** learning to make code work, who want to build good habits before smells creep in.
2. **Mid-level developers** who feel that some code is "off" or hard to change, and want precise names (Long Method, Data Clumps) and techniques for it.
3. **Senior developers and tech leads** who spend a lot of time in code review and want a repeatable framework to pass their experience on.

## Where the names come from

The names of the smells and refactorings follow the first edition of Martin Fowler's *Refactoring* (1999), which lists 22 smells. The 23rd, Dead Code, and the five groups come from Mika Mäntylä's [taxonomy of bad code smells](https://mmantyla.github.io/BadCodeSmellsTaxonomy). His five groups leave out Incomplete Library Class and Comments; this series puts them in modules 2 and 4.

The second edition (2018) renamed many of them. If that is the one you have, use this table:

| This series (1st edition) | 2nd edition |
| --- | --- |
| Long Method | Long Function |
| Switch Statements | Repeated Switches |
| Lazy Class | Lazy Element |
| Inappropriate Intimacy | Insider Trading |
| Parallel Inheritance Hierarchies, Incomplete Library Class | Not included |
| Extract Method, Inline Method, Move Method | Extract Function, Inline Function, Move Function |
| Rename Method, Add Parameter, Remove Parameter | Change Function Declaration |
| Parameterize Method | Parameterize Function |
| Replace Method with Method Object | Replace Function with Command |
| Replace Parameter with Method Call | Replace Parameter with Query |
| Replace Parameter with Explicit Methods | Remove Flag Argument |
| Replace Data Value with Object, Replace Type Code with Class | Replace Primitive with Object |
| Replace Type Code with State/Strategy, Extract Subclass | Replace Type Code with Subclasses |
| Replace Inheritance with Delegation | Replace Superclass with Delegate |
| Introduce Null Object | Introduce Special Case |
| Encapsulate Field | Encapsulate Variable |
| Consolidate Duplicate Conditional Fragments | Slide Statements |
| Extract Interface, Hide Method, Replace Array with Object, Duplicate Observed Data, Introduce Foreign Method, Introduce Local Extension, Change Bidirectional Association to Unidirectional | Not included |

## Contents

The posts are in Chinese only for now, linked from the [Chinese table of contents](/posts/code-smells-5w1h/).

### Module 1: The Bloaters

1. Long Method
2. Large Class
3. Primitive Obsession
4. Long Parameter List
5. Data Clumps

### Module 2: The Object-Orientation Abusers

6. Switch Statements
7. Temporary Field
8. Refused Bequest
9. Alternative Classes with Different Interfaces
10. Incomplete Library Class

### Module 3: The Change Preventers

11. Divergent Change
12. Shotgun Surgery
13. Parallel Inheritance Hierarchies

### Module 4: The Dispensables

14. Comments
15. Duplicate Code
16. Lazy Class
17. Data Class
18. Dead Code
19. Speculative Generality

### Module 5: The Couplers

20. Feature Envy
21. Inappropriate Intimacy
22. Message Chains
23. Middle Man

### Wrap-up: what the 23 smells have in common

A short recap at the end of Middle Man: the few ideas all 23 smells keep pointing to, and how static analysis and code review help you keep refactoring in small steps.
