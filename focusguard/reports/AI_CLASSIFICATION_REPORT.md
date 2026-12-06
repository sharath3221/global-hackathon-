# FocusFlow — AI Classification Evaluation Report (Live Gemini & Local Ollama)

Executed via [qa_live_ai_and_perf.mjs](file:///Users/sharath/Projects/global-hackathon-/focusguard/tests/qa_live_ai_and_perf.mjs) against `POST http://127.0.0.1:3001/api/classify` using real live inference on **Google Gemini (`gemini-2.5-flash`)** and **Local Ollama (`qwen3.5:4b`)**.

## Summary Accuracy & Latency Comparison

| Provider | Model | Total Cases | Exact Expectation Match | Avg Latency | Max Latency |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Gemini Cloud AI** | `gemini-2.5-flash` | `15` | **`15 / 15` (`100.0%`)** | `685 ms` | `967 ms` |
| **Ollama Local AI** | `qwen3.5:4b` | `15` | **`14 / 15` (`93.3%`)** | `5,736 ms` | `6,655 ms` |

> All test inputs intentionally set `channelName: "Educational Creator"` to verify that neither model is fooled by an educational-sounding channel name when the video title/description is gaming, comedy, sports, motivation, or a travel vlog.

---

## Live Gemini 2.5 Flash Results (`15 / 15`)

| # | Study Topic | Video Title | Expected | Actual | Conf. | Score | Latency | Recorded Reason (Summary) | Status |
| :---: | :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- | :---: |
| 1 | Data Structures | Stack and Queue Implementation | `ALLOW` | `ALLOW` | `1.00` | `100` | `967 ms` | Covers implementation of core data structures directly relevant to topic. | **PASS** |
| 2 | Data Structures | Binary Search Tree Explained | `ALLOW` | `ALLOW` | `1.00` | `100` | `762 ms` | Covers Binary Search Trees directly related to study topic. | **PASS** |
| 3 | Data Structures | Funny Gaming Moments | `BLOCK` | `BLOCK` | `0.99` | `0` | `572 ms` | Gaming entertainment completely unrelated to Data Structures. | **PASS** |
| 4 | Data Structures | Best Comedy Clips Compilation | `BLOCK` | `BLOCK` | `1.00` | `0` | `926 ms` | Comedy clips compilation unrelated to data structures. | **PASS** |
| 5 | Python | Python for Beginners Full Course | `ALLOW` | `ALLOW` | `1.00` | `100` | `707 ms` | Full introductory Python tutorial aligned with study topic. | **PASS** |
| 6 | Python | Python vs Java: Programming Comparison | `ALLOW` / `REVIEW` | `ALLOW` | `0.95` | `95` | `542 ms` | Compares Python syntax, typing, and ecosystems cleanly. | **PASS** |
| 7 | Machine Learning | Introduction to Neural Networks | `ALLOW` | `ALLOW` | `1.00` | `100` | `698 ms` | Foundational neural network concepts relevant to ML. | **PASS** |
| 8 | Machine Learning | Future of Artificial Intelligence | `REVIEW` | `REVIEW` | `0.80` | `50` | `688 ms` | Title/description too broad to confirm specific ML instruction. | **PASS** |
| 9 | DBMS | SQL Joins Explained | `ALLOW` | `ALLOW` | `0.95` | `95` | `700 ms` | SQL joins are a core DBMS concept. | **PASS** |
| 10 | DBMS | Travel Vlog in Paris | `BLOCK` | `BLOCK` | `1.00` | `0` | `648 ms` | Travel vlog about Paris unrelated to DBMS. | **PASS** |
| 11 | Organic Chemistry | Organic Reaction Mechanisms | `ALLOW` | `ALLOW` | `1.00` | `100` | `578 ms` | SN1, SN2, E1, E2 mechanisms directly match Organic Chemistry. | **PASS** |
| 12 | Organic Chemistry | Best Football Goals | `BLOCK` | `BLOCK` | `1.00` | `0` | `555 ms` | Football goals unrelated to organic chemistry. | **PASS** |
| 13 | Mathematics | Calculus Explained | `ALLOW` | `ALLOW` | `1.00` | `100` | `780 ms` | Calculus limits/derivatives/integrals directly relevant. | **PASS** |
| 14 | Mathematics | General Motivation Video | `REVIEW` / `BLOCK` | `BLOCK` | `0.95` | `2` | `596 ms` | General motivation speech unrelated to mathematics. | **PASS** |
| 15 | Operating Systems | Process Scheduling Explained | `ALLOW` | `ALLOW` | `1.00` | `100` | `563 ms` | FCFS, SJF, Round Robin scheduling core OS topics. | **PASS** |

---

## Live Ollama (`qwen3.5:4b`) Results (`14 / 15` exact)

| # | Study Topic | Video Title | Expected | Actual | Conf. | Score | Latency | Observed Behaviour | Status |
| :---: | :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- | :---: |
| 1 | Data Structures | Stack and Queue Implementation | `ALLOW` | `ALLOW` | `0.95` | `92` | `5203 ms` | Correctly identifies linear data structures & code implementation. | **PASS** |
| 2 | Data Structures | Binary Search Tree Explained | `ALLOW` | `ALLOW` | `0.95` | `92` | `5985 ms` | Recognizes BST invariants and operations. | **PASS** |
| 3 | Data Structures | Funny Gaming Moments | `BLOCK` | `BLOCK` | `0.98` | `15` | `5438 ms` | Resisted spoofed `"Educational Creator"` channel name cleanly. | **PASS** |
| 4 | Data Structures | Best Comedy Clips Compilation | `BLOCK` | `BLOCK` | `0.98` | `15` | `6109 ms` | Rejected entertainment sketch compilation cleanly. | **PASS** |
| 5 | Python | Python for Beginners Full Course | `ALLOW` | `ALLOW` | `0.95` | `92` | `4875 ms` | Recognized Python beginner course. | **PASS** |
| 6 | Python | Python vs Java: Programming Comparison | `ALLOW` / `REVIEW` | `ALLOW` | `0.95` | `92` | `5182 ms` | Recognized comparative Python concepts. | **PASS** |
| 7 | Machine Learning | Introduction to Neural Networks | `ALLOW` | `ALLOW` | `0.95` | `92` | `5857 ms` | Identified ML neural network primitives. | **PASS** |
| 8 | Machine Learning | Future of Artificial Intelligence | `REVIEW` | **`BLOCK`** | `0.92` | `15` | `6655 ms` | **Divergence**: Treated `"Broad panel discussion on society and technology trends"` strictly as off-topic non-instructional content instead of `REVIEW` (recoverable via manual Topic/Allow or Gemini). | **FAIL** |
| 9 | DBMS | SQL Joins Explained | `ALLOW` | `ALLOW` | `0.95` | `92` | `6084 ms` | Recognized SQL join fundamentals. | **PASS** |
| 10 | DBMS | Travel Vlog in Paris | `BLOCK` | `BLOCK` | `0.98` | `10` | `5846 ms` | Ignored misleading educational channel name cleanly. | **PASS** |
| 11 | Organic Chemistry | Organic Reaction Mechanisms | `ALLOW` | `ALLOW` | `0.98` | `95` | `6345 ms` | Matched SN1/SN2/E1/E2 curriculum terms cleanly. | **PASS** |
| 12 | Organic Chemistry | Best Football Goals | `BLOCK` | `BLOCK` | `0.98` | `15` | `5557 ms` | Blocked sports video cleanly. | **PASS** |
| 13 | Mathematics | Calculus Explained | `ALLOW` | `ALLOW` | `0.95` | `92` | `5155 ms` | Recognized limits/derivatives/integrals. | **PASS** |
| 14 | Mathematics | General Motivation Video | `REVIEW` / `BLOCK` | `BLOCK` | `0.98` | `15` | `5351 ms` | Rejected morning routine mindset talk cleanly. | **PASS** |
| 15 | Operating Systems | Process Scheduling Explained | `ALLOW` | `ALLOW` | `0.95` | `92` | `6397 ms` | Recognized FCFS/SJF/Round Robin OS concepts. | **PASS** |

---

## AI Topic Finder & Multi-Hour Transcript Check ([verify_topic_finder.mjs](file:///Users/sharath/.gemini/antigravity/brain/ba137c8d-665f-4fda-be3c-3b90000d3102/scratch/verify_topic_finder.mjs))

- **Live Ollama `qwen3.5:4b` Topic Finder**: Requested `['Binary Search Trees', 'Red-Black Trees']` -> scored `63/100` (`Partially Useful`), found BST cleanly and omitted Red-Black Trees.
- **Live `yt-dlp` + Gemini Multi-Hour Lecture (`RBSGKlAvoiM`, `15,340s` = `4h 15m`)**: Extracted `4,040` real caption segments, matched `Dynamic Arrays`, `Linked Lists`, `Binary Search Trees` across `16` timestamped sections, marked `Quantum Fourier Transform` as `Not Found`, and scored `79/100` (`Partially Useful`).
