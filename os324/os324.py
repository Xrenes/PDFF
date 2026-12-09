#!/usr/bin/env python3
"""os324: ask in plain English, get a C program for the CSE 324 OS lab written to a file.

Example:
    os324 write FCFS scheduling in C on the desktop in a.c
    os324 now make it round robin with quantum 4
"""
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from getpass import getpass

API_URL = "https://api.groq.com/openai/v1/chat/completions"
MODEL = os.environ.get("OS324_MODEL", "llama-3.3-70b-versatile")
HOME = os.path.expanduser("~")
CONFIG_DIR = os.path.join(HOME, ".config", "os324")
KEY_FILE = os.path.join(CONFIG_DIR, "key")
HISTORY_FILE = os.path.join(CONFIG_DIR, "history.json")
MAX_HISTORY = 6
DIR_WORDS = {
    "desktop": "Desktop", "documents": "Documents", "downloads": "Downloads",
    "home": "", "here": None, "current": None,
}

KNOWLEDGE = r'''=== COURSE: CSE 324 Operating Systems Lab, Labs 5 (CPU scheduling) and 6 (deadlock, page replacement) ===

OUTPUT RULES
- Output exactly one complete C program that compiles with: gcc prog.c -o prog (C99/C11, only <stdio.h>).
- NO comments of any kind in the code. No explanation before or after it.
- Follow the reference skeletons below exactly: same global arrays, same function names
  (pick_next, add_arrivals, is_safe, print_sequence, request, detect, find_victim, simulate),
  same prompts, same printf formats, same tie-break rules. Change only what the request requires.
- Processes are stored at index 0..n-1. Scheduling prints them as P1..Pn (i + 1).
  Banker and detection print them as P0..Pn-1 (i).
- Use float totals for averages, %.2f output, 100.0 * x / y for percentages, printf("%.2f%%").
- If the request gives concrete numbers, still read input with scanf (the student runs ./prog < input.txt),
  unless the request says to hard-code the data.
- When the user asks for a change to a previous program (new quantum, extra column, more processes,
  different tie rule, larger number = higher priority, etc.), output the whole updated program again.

DEFINITIONS
AT arrival, BT burst, CT completion, TAT = CT - AT, WT = TAT - BT, RT = first CPU start - AT.
Context switch: count when last != -1 && last != p (first dispatch is not a switch; last is kept across idle).
CPU utilisation = 100.0 * busy / time (time = CT of the last process). Idle += next - time BEFORE time = next.
Smaller priority number = higher priority. Ties: earlier arrival, then lower index.
RR rule: new arrivals at the end of a slice join the queue BEFORE the preempted process (add_arrivals first).
Need = Max - Allocation. Banker scans P0..Pn-1 repeatedly; request checks Need, then Available, then pretend-grant + is_safe, roll back all three arrays if unsafe.
Detection: same loop with Request instead of Need, finish starts 0 for all, unfinished = deadlocked.
Paging: frame[i] = -1 empty. FIFO victim = min loaded[], LRU victim = min used[] (used updated on hits too),
Optimal victim = largest next use (next = nr if never used again), search from now + 1, ties keep lowest frame.

=== REFERENCE 1: FCFS (fcfs.c) ===
#include <stdio.h>

#define MAX 20

int n;
int at[MAX], bt[MAX];
int ct[MAX], tat[MAX], wt[MAX];
int done[MAX];

int pick_next(int time)
{
    int best = -1;
    for (int i = 0; i < n; i++)
        if (!done[i] && at[i] <= time)
            if (best == -1 || at[i] < at[best])
                best = i;
    return best;
}

int main()
{
    int time = 0;
    float total_wt = 0, total_tat = 0;

    printf("Enter number of processes: ");
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        printf("Enter AT and BT of P%d: ", i + 1);
        scanf("%d %d", &at[i], &bt[i]);
        done[i] = 0;
    }

    printf("\nGantt:");
    for (int k = 0; k < n; k++) {
        int p = pick_next(time);
        if (p == -1) {
            int next = -1;
            for (int i = 0; i < n; i++)
                if (!done[i] && (next == -1 || at[i] < next))
                    next = at[i];
            printf(" idle [%d-%d]", time, next);
            time = next;
            p = pick_next(time);
        }
        printf(" P%d [%d-%d]", p + 1, time, time + bt[p]);
        time += bt[p];
        ct[p] = time;
        tat[p] = ct[p] - at[p];
        wt[p] = tat[p] - bt[p];
        done[p] = 1;
        total_wt += wt[p];
        total_tat += tat[p];
    }

    printf("\n\nProcess   AT   BT   CT  TAT   WT\n");
    for (int i = 0; i < n; i++)
        printf("P%-6d %4d %4d %4d %4d %4d\n", i + 1, at[i], bt[i], ct[i], tat[i], wt[i]);
    printf("\nAverage waiting time    : %.2f\n", total_wt / n);
    printf("Average turnaround time : %.2f\n", total_tat / n);
    return 0;
}

=== REFERENCE 2: SJF (sjf.c) = FCFS with this pick_next ===
int pick_next(int time)
{
    int best = -1;
    for (int i = 0; i < n; i++)
        if (!done[i] && at[i] <= time)
            if (best == -1 || bt[i] < bt[best] ||
                (bt[i] == bt[best] && at[i] < at[best]))
                best = i;
    return best;
}

=== REFERENCE 3: Priority non-preemptive (priority.c) = FCFS plus ===
globals: int n, pr[MAX];
input:   printf("Enter AT, BT and priority of P%d: ", i + 1);
         scanf("%d %d %d", &at[i], &bt[i], &pr[i]);
int pick_next(int time)
{
    int best = -1;
    for (int i = 0; i < n; i++)
        if (!done[i] && at[i] <= time)
            if (best == -1 || pr[i] < pr[best] ||
                (pr[i] == pr[best] && at[i] < at[best]))
                best = i;
    return best;
}
(If asked "larger number = higher priority", use pr[i] > pr[best].)

=== REFERENCE 4: Round Robin (rr.c) ===
#include <stdio.h>

#define MAX  20
#define MAXQ 1000

int n, q;
int at[MAX], bt[MAX], rem[MAX];
int ct[MAX], added[MAX];

int queue[MAXQ], front = 0, rear = 0;

void add_arrivals(int time)
{
    while (1) {
        int p = -1;
        for (int i = 0; i < n; i++)
            if (!added[i] && at[i] <= time && (p == -1 || at[i] < at[p]))
                p = i;
        if (p == -1)
            break;
        queue[rear++] = p;
        added[p] = 1;
    }
}

int main()
{
    int time = 0, completed = 0, last = -1, switches = 0;
    float total_wt = 0, total_tat = 0;

    printf("Enter number of processes: ");
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        printf("Enter AT and BT of P%d: ", i + 1);
        scanf("%d %d", &at[i], &bt[i]);
        rem[i] = bt[i];
        added[i] = 0;
    }
    printf("Enter time quantum: ");
    scanf("%d", &q);

    printf("\nGantt:");
    add_arrivals(time);
    while (completed < n) {
        if (front == rear) {
            int next = -1;
            for (int i = 0; i < n; i++)
                if (!added[i] && (next == -1 || at[i] < next))
                    next = at[i];
            printf(" idle [%d-%d]", time, next);
            time = next;
            add_arrivals(time);
            continue;
        }
        int p = queue[front++];
        int run = (rem[p] < q) ? rem[p] : q;
        if (last != -1 && last != p)
            switches++;
        last = p;
        printf(" P%d [%d-%d]", p + 1, time, time + run);

        time += run;
        rem[p] -= run;
        add_arrivals(time);
        if (rem[p] > 0)
            queue[rear++] = p;
        else {
            ct[p] = time;
            completed++;
        }
    }

    printf("\n\nProcess   AT   BT   CT  TAT   WT\n");
    for (int i = 0; i < n; i++) {
        int tat = ct[i] - at[i], wt = tat - bt[i];
        total_tat += tat;
        total_wt += wt;
        printf("P%-6d %4d %4d %4d %4d %4d\n", i + 1, at[i], bt[i], ct[i], tat, wt);
    }
    printf("\nAverage waiting time    : %.2f\n", total_wt / n);
    printf("Average turnaround time : %.2f\n", total_tat / n);
    printf("Context switches        : %d\n", switches);
    return 0;
}

=== REFERENCE 5: FCFS + CPU utilisation (fcfs_util.c) = FCFS plus ===
main: int time = 0, idle = 0, busy = 0;
idle branch: printf(" idle [%d-%d]", time, next); idle += next - time; time = next;
after printing the slice: busy += bt[p];
end: printf("Total idle time: %d\n", idle);
     printf("CPU utilisation: %.2f%%\n", 100.0 * busy / time);

=== REFERENCE 6: RR + response time (rr_response.c) = RR plus ===
global: int first[MAX];   input loop: first[i] = -1;
float total_wt = 0, total_tat = 0, total_rt = 0;
after int p = queue[front++];  ->  if (first[p] == -1) first[p] = time;
in the result loop: int rt = first[i] - at[i]; total_rt += rt;
end: for (int i = 0; i < n; i++) printf("P%d response: %d\n", i + 1, first[i] - at[i]);
     printf("Average response time: %.2f\n", total_rt / n);

=== REFERENCE 7: SRTF / preemptive SJF (srtf.c) ===
#include <stdio.h>
#define MAX 20
int main(void)
{
    int n, at[MAX], bt[MAX], rem[MAX], ct[MAX];
    int first[MAX], time = 0, completed = 0;
    double sum_wt = 0, sum_tat = 0;
    scanf("%d", &n);
    for (int i = 0; i < n; i++) {
        scanf("%d %d", &at[i], &bt[i]);
        rem[i] = bt[i]; first[i] = -1;
    }
    printf("Gantt (unit slices):\n");
    while (completed < n) {
        int p = -1;
        for (int i = 0; i < n; i++) {
            if (at[i] <= time && rem[i] > 0 &&
                (p == -1 || rem[i] < rem[p] ||
                 (rem[i] == rem[p] && at[i] < at[p])))
                p = i;
        }
        if (p == -1) {
            printf("idle [%d-%d] ", time, time + 1);
            time++;
            continue;
        }
        if (first[p] == -1) first[p] = time;
        printf("P%d [%d-%d] ", p + 1, time, time + 1);
        rem[p]--; time++;
        if (rem[p] == 0) {
            ct[p] = time;
            completed++;
        }
    }
    printf("\nP AT BT CT TAT WT RT\n");
    for (int i = 0; i < n; i++) {
        int tat = ct[i] - at[i], wt = tat - bt[i];
        printf("P%d %d %d %d %d %d %d\n", i+1, at[i], bt[i],
               ct[i], tat, wt, first[i] - at[i]);
        sum_wt += wt; sum_tat += tat;
    }
    printf("Average WT: %.2f\n", sum_wt / n);
    printf("Average TAT: %.2f\n", sum_tat / n);
    return 0;
}
(Preemptive Priority = same unit-time loop, compare pr[] instead of rem[], input "%d %d %d".)

=== REFERENCE 8: Banker's algorithm (bankers.c) ===
#include <stdio.h>

#define MAXP 10
#define MAXR 10

int n, m;
int alloc[MAXP][MAXR];
int max[MAXP][MAXR];
int need[MAXP][MAXR];
int avail[MAXR];

int is_safe(int seq[])
{
    int work[MAXR], finish[MAXP], count = 0;
    for (int j = 0; j < m; j++) work[j] = avail[j];
    for (int i = 0; i < n; i++) finish[i] = 0;

    while (count < n) {
        int found = 0;
        for (int i = 0; i < n; i++) {
            if (finish[i])
                continue;
            int ok = 1;
            for (int j = 0; j < m; j++)
                if (need[i][j] > work[j]) { ok = 0; break; }
            if (ok) {
                for (int j = 0; j < m; j++)
                    work[j] += alloc[i][j];
                finish[i] = 1;
                seq[count++] = i;
                found = 1;
            }
        }
        if (!found)
            return 0;
    }
    return 1;
}

void print_sequence(int seq[])
{
    printf("Safe sequence: ");
    for (int i = 0; i < n; i++)
        printf("P%d%s", seq[i], (i < n - 1) ? " -> " : "\n");
}

void request(int p, int req[])
{
    int seq[MAXP];
    for (int j = 0; j < m; j++) {
        if (req[j] > need[p][j]) {
            printf("Error: P%d asked for more than its maximum claim.\n", p);
            return;
        }
        if (req[j] > avail[j]) {
            printf("P%d must WAIT: not enough resources available now.\n", p);
            return;
        }
    }
    for (int j = 0; j < m; j++) {
        avail[j] -= req[j];
        alloc[p][j] += req[j];
        need[p][j] -= req[j];
    }
    if (is_safe(seq)) {
        printf("Request GRANTED. ");
        print_sequence(seq);
    } else {
        printf("Request DENIED: it would leave the system unsafe.\n");
        for (int j = 0; j < m; j++) {
            avail[j] += req[j];
            alloc[p][j] -= req[j];
            need[p][j] += req[j];
        }
    }
}

int main()
{
    int seq[MAXP], req[MAXR], p;

    printf("Enter number of processes and resource types: ");
    scanf("%d %d", &n, &m);
    printf("Enter Allocation matrix:\n");
    for (int i = 0; i < n; i++) {
        printf("  P%d: ", i);
        for (int j = 0; j < m; j++) scanf("%d", &alloc[i][j]);
    }
    printf("Enter Max matrix:\n");
    for (int i = 0; i < n; i++) {
        printf("  P%d: ", i);
        for (int j = 0; j < m; j++) scanf("%d", &max[i][j]);
    }
    printf("Enter Available: ");
    for (int j = 0; j < m; j++) scanf("%d", &avail[j]);

    printf("\nNeed matrix (Max - Allocation):\n");
    for (int i = 0; i < n; i++) {
        printf("  P%d: ", i);
        for (int j = 0; j < m; j++) {
            need[i][j] = max[i][j] - alloc[i][j];
            printf("%3d", need[i][j]);
        }
        printf("\n");
    }

    if (is_safe(seq)) {
        printf("\nThe system is in a SAFE state.\n");
        print_sequence(seq);
    } else {
        printf("\nThe system is NOT in a safe state.\n");
    }

    while (1) {
        printf("\nRequesting process (-1 to quit): ");
        scanf("%d", &p);
        if (p < 0 || p >= n)
            break;
        printf("Request vector: ");
        for (int j = 0; j < m; j++) scanf("%d", &req[j]);
        request(p, req);
    }
    return 0;
}

=== REFERENCE 9: Deadlock detection (detect.c) ===
#include <stdio.h>
#define MAXP 10
#define MAXR 10
int n, m, alloc[MAXP][MAXR], req[MAXP][MAXR], avail[MAXR];

void detect()
{
    int work[MAXR], finish[MAXP], found = 1, dead = 0;
    for (int j = 0; j < m; j++) work[j] = avail[j];
    for (int i = 0; i < n; i++) finish[i] = 0;

    while (found) {
        found = 0;
        for (int i = 0; i < n; i++) {
            if (finish[i])
                continue;
            int ok = 1;
            for (int j = 0; j < m; j++)
                if (req[i][j] > work[j]) { ok = 0; break; }
            if (ok) {
                for (int j = 0; j < m; j++)
                    work[j] += alloc[i][j];
                finish[i] = 1;
                found = 1;
            }
        }
    }
    for (int i = 0; i < n; i++)
        if (!finish[i]) {
            if (!dead) printf("DEADLOCK! Deadlocked processes:");
            printf(" P%d", i);
            dead = 1;
        }
    printf(dead ? "\n" : "No deadlock: every process can finish.\n");
}

int main(void)
{
    printf("Enter processes and resource types: ");
    scanf("%d %d", &n, &m);
    printf("Enter Allocation matrix:\n");
    for (int i = 0; i < n; i++)
        for (int j = 0; j < m; j++) scanf("%d", &alloc[i][j]);
    printf("Enter Request matrix:\n");
    for (int i = 0; i < n; i++)
        for (int j = 0; j < m; j++) scanf("%d", &req[i][j]);
    printf("Enter Available: ");
    for (int j = 0; j < m; j++) scanf("%d", &avail[j]);
    detect();
    return 0;
}

=== REFERENCE 10: FIFO page replacement (fifo.c) ===
#include <stdio.h>

#define MAXF 10
#define MAXR 50

int nf, nr;
int ref[MAXR];
int frame[MAXF];
int loaded[MAXF];
int used[MAXF];

int find_victim(int now)
{
    int v = 0;
    for (int i = 1; i < nf; i++)
        if (loaded[i] < loaded[v])
            v = i;
    return v;
}

int main()
{
    int faults = 0;

    printf("Enter number of frames: ");
    scanf("%d", &nf);
    printf("Enter length of reference string: ");
    scanf("%d", &nr);
    printf("Enter reference string: ");
    for (int t = 0; t < nr; t++)
        scanf("%d", &ref[t]);
    for (int i = 0; i < nf; i++)
        frame[i] = -1;

    printf("\n Ref |");
    for (int i = 0; i < nf; i++)
        printf("  F%d", i + 1);
    printf(" | Result\n");

    for (int t = 0; t < nr; t++) {
        int page = ref[t], hit = -1, empty = -1, out = -1;
        for (int i = 0; i < nf; i++) {
            if (frame[i] == page)
                hit = i;
            if (frame[i] == -1 && empty == -1)
                empty = i;
        }

        if (hit != -1) {
            used[hit] = t;
        } else {
            faults++;
            int slot = (empty != -1) ? empty : find_victim(t);
            out = frame[slot];
            frame[slot] = page;
            loaded[slot] = t;
            used[slot] = t;
        }

        printf("%4d |", page);
        for (int i = 0; i < nf; i++) {
            if (frame[i] == -1) printf("   -");
            else                printf("%4d", frame[i]);
        }
        if (hit != -1)       printf(" | Hit\n");
        else if (out == -1)  printf(" | Fault\n");
        else                 printf(" | Fault, %d out\n", out);
    }

    printf("\nPage faults : %d\n", faults);
    printf("Page hits   : %d\n", nr - faults);
    printf("Hit ratio   : %.2f%%\n", 100.0 * (nr - faults) / nr);
    return 0;
}

=== REFERENCE 11: LRU (lru.c) = FIFO with ===
int find_victim(int now)
{
    int v = 0;
    for (int i = 1; i < nf; i++)
        if (used[i] < used[v])
            v = i;
    return v;
}

=== REFERENCE 12: Optimal (optimal.c) = FIFO with ===
int find_victim(int now)
{
    int v = 0, farthest = -1;
    for (int i = 0; i < nf; i++) {
        int next = nr;
        for (int t = now + 1; t < nr; t++)
            if (ref[t] == frame[i]) { next = t; break; }
        if (next > farthest) {
            farthest = next;
            v = i;
        }
    }
    return v;
}

=== REFERENCE 13: All three policies in one program (paging.c) ===
#include <stdio.h>
#define MAXF 10
#define MAXR 50
int nf, nr, ref[MAXR], frame[MAXF], loaded[MAXF], used[MAXF];

int find_victim(int now, int algo)
{
    int v = 0, farthest = -1;
    for (int i = 0; i < nf; i++) {
        if (algo == 0 && loaded[i] < loaded[v]) v = i;
        if (algo == 1 && used[i] < used[v]) v = i;
        if (algo == 2) {
            int next = nr;
            for (int t = now + 1; t < nr; t++)
                if (ref[t] == frame[i]) { next = t; break; }
            if (next > farthest) { farthest = next; v = i; }
        }
    }
    return v;
}

int simulate(int algo)
{
    int faults = 0;
    for (int i = 0; i < nf; i++) {
        frame[i] = -1; loaded[i] = used[i] = -1;
    }
    for (int t = 0; t < nr; t++) {
        int hit = -1, empty = -1;
        for (int i = 0; i < nf; i++) {
            if (frame[i] == ref[t]) hit = i;
            if (frame[i] == -1 && empty == -1) empty = i;
        }
        if (hit != -1) { used[hit] = t; continue; }
        faults++;
        int slot = empty != -1 ? empty : find_victim(t, algo);
        frame[slot] = ref[t]; loaded[slot] = used[slot] = t;
    }
    return faults;
}

int main(void)
{
    const char *name[] = {"FIFO", "LRU", "Optimal"};
    scanf("%d %d", &nf, &nr);
    for (int t = 0; t < nr; t++) scanf("%d", &ref[t]);
    printf("Algorithm  Faults  Hits  Hit ratio\n");
    for (int a = 0; a < 3; a++) {
        int f = simulate(a);
        printf("%-10s %6d %5d %9.2f%%\n", name[a], f,
               nr-f, 100.0*(nr-f)/nr);
    }
    return 0;
}

=== INPUT FORMATS (for ./prog < file.txt) ===
Scheduling: n, then n lines "AT BT" (Priority: "AT BT PR"), RR then the quantum on its own line.
Banker: "n m", n Allocation rows, n Max rows, Available, then repeated "process" + request vector, ending with -1.
Detection: "n m", Allocation rows, Request rows, Available.
Paging: frames, length, reference string. (paging.c reads "nf nr" then the string.)

=== KNOWN-CORRECT RESULTS (use to sanity-check reasoning) ===
Lab example P1(0,7) P2(2,4) P3(4,1) P4(5,4), priorities 3 1 4 2:
FCFS avg WT 4.75 TAT 8.75 | SJF 4.00/8.00 | Priority 5.50/9.50 | RR q=2 5.00/9.00, 8 switches
RR q=1 WT 5.50, 14 switches, avg RT 0.75 | RR q=4 WT 4.50, 4 switches, avg RT 3.25 | SRTF WT 3.00 TAT 7.00
Idle example P1(0,3) P2(1,2) P3(8,4): idle 3, utilisation 75.00%.
Task: (0,6)(1,8)(2,7)(3,3)(30,2): FCFS 7.00/12.20, SJF 5.00/10.20, Priority(3 1 4 2 5) 6.20/11.40, RR q=3 8.80/14.00; idle 24-30.
Banker classic: Alloc 010 200 302 211 002, Max 753 322 902 222 433, Avail 332 -> safe P1 P3 P4 P0 P2;
P1(1,0,2) granted, P4(3,3,0) wait, P0(0,2,0) denied.
Ref 7 0 1 2 0 3 0 4 2 3 0 3 2 1 2 0 1 7 0 1, 3 frames: FIFO 15, LRU 12, Optimal 9 faults.
Ref 1 2 3 4 2 1 5 6 2 1 2 3 7 6 3 2 1 2 3 6: 3 frames FIFO 16 LRU 15 OPT 11; 4 frames FIFO 14 LRU 10 OPT 8.
Belady: 1 2 3 4 1 2 5 1 2 3 4 5, FIFO 3 frames 9 faults, 4 frames 10.'''

PATH_RULES = """
Your reply has exactly two parts:
1. First line: PATH: <file path>. Use the place and file name the user asked for.
   Words like "desktop" mean ~/Desktop, "documents" ~/Documents, "home" ~, "here" the current folder (.).
   If no file name is given, choose the course name (fcfs.c, sjf.c, priority.c, rr.c, srtf.c, bankers.c,
   detect.c, fifo.c, lru.c, optimal.c, paging.c). If no place is given, use the current folder.
   If the user asks to change the previous program and names no file, reuse the previous path.
2. Then the complete C program in one ```c fenced block. Nothing else.
"""


def load_key():
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if key:
        return key
    if os.path.exists(KEY_FILE):
        with open(KEY_FILE) as f:
            return f.read().strip()
    key = getpass("Groq API key (saved to ~/.config/os324/key): ").strip()
    if not key:
        sys.exit("No key given.")
    os.makedirs(CONFIG_DIR, mode=0o700, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(KEY_FILE, flags, 0o600), "w") as f:
        f.write(key)
    return key


def load_history():
    try:
        with open(HISTORY_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def save_history(history):
    os.makedirs(CONFIG_DIR, exist_ok=True)
    with open(HISTORY_FILE, "w") as f:
        json.dump(history[-MAX_HISTORY:], f)


def ask(key, messages):
    body = json.dumps({"model": MODEL, "messages": messages, "temperature": 0.1}).encode()
    req = urllib.request.Request(API_URL, data=body, headers={
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
        "User-Agent": "os324",
    })
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)["choices"][0]["message"]["content"]
    except urllib.error.HTTPError as e:
        if e.code == 401:
            sys.exit("The Groq key was rejected. Delete ~/.config/os324/key and run again.")
        if e.code == 429:
            sys.exit("Groq rate limit reached. Wait a minute and try again.")
        sys.exit("Groq error %d: %s" % (e.code, e.read().decode(errors="replace")[:300]))
    except urllib.error.URLError as e:
        sys.exit("Could not reach Groq (check the internet connection): %s" % e.reason)


def parse_reply(text):
    """Returns (path or None, code)."""
    m = re.search(r"^\s*PATH:\s*(.+?)\s*$", text, re.M)
    path = m.group(1).strip().strip("`'\"") if m else None
    block = re.search(r"```[a-zA-Z]*\n(.*?)```", text, re.S)
    code = block.group(1) if block else re.sub(r"^\s*PATH:.*$", "", text, flags=re.M)
    return path, code.strip() + "\n"


def resolve_path(path, default="a.c"):
    path = (path or default).strip()
    words = path.replace("\\", "/").split("/")
    if len(words) > 1 and words[0].lower() in DIR_WORDS and DIR_WORDS[words[0].lower()] is not None:
        path = os.path.join(HOME, DIR_WORDS[words[0].lower()], *words[1:])
    path = os.path.abspath(os.path.expanduser(path))
    if not path.endswith(".c"):
        path += ".c"
    return path


def is_allowed(path):
    """Only plain .c files under home or the current folder; no hidden, bin or PATH folders, no symlinks."""
    real = os.path.realpath(path)
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.c", os.path.basename(real)) or os.path.islink(path):
        return False
    exe = os.path.splitext(real)[0]
    if os.path.lexists(exe) and not (os.path.isfile(exe) and os.path.isfile(real)):
        return False
    bases = [os.path.realpath(os.getcwd()), os.path.realpath(HOME)]
    if not any(real.startswith(b + os.sep) for b in bases):
        return False
    folder = os.path.dirname(real)
    for part in folder.split(os.sep):
        name = part.casefold().rstrip(". ")
        if part.startswith(".") or name in ("bin", "sbin"):
            return False
    path_dirs = {os.path.normcase(os.path.realpath(d)) for d in os.environ.get("PATH", "").split(os.pathsep) if d}
    return os.path.normcase(folder) not in path_dirs and not os.path.islink(exe)


def compile_c(path):
    path = os.path.realpath(path)
    exe = os.path.splitext(path)[0]
    try:
        r = subprocess.run(["gcc", path, "-o", exe], capture_output=True, text=True)
    except FileNotFoundError:
        return None, "gcc not found (install it: sudo apt install build-essential)"
    return r.returncode == 0, r.stderr.strip()


def main():
    request = " ".join(sys.argv[1:]).strip()
    if not request or request in ("-h", "--help"):
        print(__doc__.strip())
        print("\nos324 --reset   forget the previous programs")
        return
    if request == "--reset":
        save_history([])
        print("History cleared.")
        return

    key = load_key()
    history = load_history()
    system = KNOWLEDGE + "\n\n" + PATH_RULES
    messages = [{"role": "system", "content": system}]
    messages += [{"role": h["role"], "content": h["content"]} for h in history]
    messages.append({"role": "user", "content": request + "\n(Current folder: %s)" % os.getcwd()})

    reply = ask(key, messages)
    path, code = parse_reply(reply)
    last_path = next((h.get("path") for h in reversed(history) if h.get("path")), None)
    path = resolve_path(path or last_path)
    if not is_allowed(path):
        sys.exit("Refusing to write %s: choose a place inside your home or current folder "
                 "(not a hidden or bin folder)." % path)

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(code)

    ok, err = compile_c(path)
    if ok is False:
        messages.append({"role": "assistant", "content": reply})
        messages.append({"role": "user", "content": "gcc failed:\n" + err[:2000] + "\nReply again in the same format with the fixed program."})
        reply = ask(key, messages)
        _, code = parse_reply(reply)
        with open(path, "w") as f:
            f.write(code)
        ok, err = compile_c(path)

    history += [
        {"role": "user", "content": request},
        {"role": "assistant", "content": "PATH: %s\n```c\n%s```" % (path, code), "path": path},
    ]
    save_history([{k: v for k, v in h.items()} for h in history])

    if ok:
        print("✓ %s written and compiled. Run: %s" % (path, path[:-2]))
    elif ok is None:
        print("✓ %s written. %s" % (path, err))
    else:
        print("✓ %s written, but gcc still reports:\n%s" % (path, err))


if __name__ == "__main__":
    main()
