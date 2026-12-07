| cell | route | n | median CER (folded) | mean CER (folded) | median CER (raw) | pages CER>10% (folded) | invented lines | Opus accept | Gemini accept |
|---|---|---|---|---|---|---|---|---|---|
| jpr | arm-p | 2 | 0.061 | 0.061 | 0.281 | 0 | 0 | 0/2 | 0/0 |
| jpr | base-p | 2 | 0.061 | 0.061 | 0.281 | 0 | 0 | 0/2 | 0/2 |
| jpr | pL-opus | 2 | 0.061 | 0.061 | 0.288 | 0 | 0 | 2/2 | 0/2 |
| jpr | p-agy | 1 | 0.107 | 0.107 | 0.500 | 1 | 0 | 0/1 | 0/1 |
| jpr | opus-alone | 2 | 0.129 | 0.129 | 0.352 | 1 | 0 | 0/0 | 0/0 |
| jpr | p-opus | 1 | 0.179 | 0.179 | 0.625 | 1 | 0 | 0/1 | 0/1 |
| kor | p-agy | 13 | 0.017 | 0.032 | 0.048 | 0 | 0 | 7/13 | 4/13 |
| kor | arm-p | 13 | 0.018 | 0.028 | 0.048 | 0 | 0 | 11/13 | 0/0 |
| kor | base-p | 13 | 0.018 | 0.028 | 0.048 | 0 | 0 | 11/13 | 4/13 |
| kor | opus-alone | 13 | 0.019 | 0.035 | 0.051 | 1 | 0 | 0/0 | 0/0 |
| kor | p-opus | 13 | 0.026 | 0.030 | 0.057 | 0 | 0 | 10/13 | 6/12 |
| kor | bandit>opus | 13 | 0.030 | 0.037 | 0.071 | 0 | 0 | 0/0 | 0/0 |
| kor | bandit | 13 | 0.044 | 0.054 | 0.087 | 2 | 0 | 0/0 | 0/0 |
| manuscript | agy | 3 | 0.108 | 0.157 | 0.124 | 3 | 3 | 0/3 | 0/3 |
| manuscript | opus-read | 3 | 0.115 | 0.359 | 0.120 | 2 | 3 | 1/3 | 0/3 |
| manuscript | strips | 3 | 0.140 | 0.164 | 0.154 | 2 | 2 | 3/3 | 1/3 |
| manuscript | two-read | 3 | 0.145 | 0.168 | 0.158 | 2 | 2 | 3/3 | 1/3 |
| manuscript | makhzan>opus | 3 | 0.161 | 0.176 | 0.174 | 3 | 2 | 3/3 | 1/3 |
| manuscript | makhzan | 3 | 0.516 | 0.565 | 0.529 | 3 | 7 | 0/3 | 0/3 |
| print | makhzan>opus | 2 | 0.174 | 0.174 | 0.179 | 1 | 3 | 1/2 | 0/2 |
| print | strips | 2 | 0.186 | 0.186 | 0.191 | 1 | 2 | 0/2 | 0/2 |
| print | two-read | 2 | 0.189 | 0.189 | 0.198 | 1 | 3 | 0/2 | 0/2 |
| print | opus-read | 2 | 0.197 | 0.197 | 0.200 | 2 | 2 | 1/2 | 0/2 |
| print | agy | 2 | 0.526 | 0.526 | 0.534 | 2 | 3 | 0/2 | 0/2 |
| print | makhzan | 2 | 0.828 | 0.828 | 0.851 | 2 | 35 | 0/2 | 0/2 |

Judge vs CER: pairs (same page, two routes) where one judge accepts route A and rejects route B
  opus_accept: accepted route has lower CER 41, higher 13, within 0.5pt 13
  gemini_accept: accepted route has lower CER 11, higher 7, within 0.5pt 9

Split verdicts (Opus accept, Gemini reject) vs (both accept) vs (both reject): median folded CER
  opus=False gemini=False: n=29 median CER 0.109 mean 0.267
  opus=False gemini=True: n=4 median CER 0.022 mean 0.022
  opus=True gemini=False: n=28 median CER 0.051 mean 0.072
  opus=True gemini=True: n=13 median CER 0.023 mean 0.063
