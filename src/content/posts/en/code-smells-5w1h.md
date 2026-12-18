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

## Contents

### Module 1: The Bloaters

1. Long Method (Chinese only for now)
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

### Wrap-up: a culture of continuous improvement

24. The patterns shared by all 23 smells, making 5W1H a habit, automating detection with static analysis, and building a review and refactoring culture.
