/**
 * The literature check behind /admin/router/method (#1384, 2026-11-29/30). Every source here was opened during
 * the check (abstract page, proceedings page or the document itself) and its title, authors and year read there.
 * Sources that could not be opened are in NOT_VERIFIED and are not cited on the page as evidence.
 */

export interface Source {
  id: string;
  cite: string;
  title: string;
  href: string;
  shows: string;
}

export const SOURCES: Record<string, Source> = {
  lommel2013: { id: 'lommel2013', cite: 'Lommel, Burchardt, Uszkoreit 2013, Translating and the Computer 35', title: 'Multidimensional Quality Metrics: A Flexible System for Assessing Translation Quality', href: 'https://aclanthology.org/www.mt-archive.info/10/Aslib-2013-Lommel.pdf', shows: 'The original MQM score: (minor + 5 × major + 10 × critical) ÷ words. The authors call the weights unresolved.' },
  freitag2021: { id: 'freitag2021', cite: 'Freitag et al. 2021, TACL 9', title: 'Experts, Errors, and Context: A Large-Scale Study of Human Evaluation for Machine Translation', href: 'https://aclanthology.org/2021.tacl-1.87/', shows: 'Professional translators tag each error with a severity; minor 1, major 5, untranslated 25. They tried major weights of 1 to 10 and found 5 worked best.' },
  lommel2024: { id: 'lommel2024', cite: 'Lommel et al. 2024, arXiv 2405.16969', title: 'The Multi-Range Theory of Translation Quality Measurement', href: 'https://arxiv.org/abs/2405.16969', shows: 'Current MQM defaults: neutral 0, minor 1, major 5, critical 25; one critical error often fails a text outright; samples under about 250 words need statistical quality control.' },
  specia2021: { id: 'specia2021', cite: 'Specia et al. 2021, WMT', title: 'Findings of the WMT 2021 Shared Task on Quality Estimation', href: 'https://aclanthology.org/2021.wmt-1.71', shows: 'A shared task on spotting translations with critical errors, kept apart from ordinary quality scoring.' },
  nist621: { id: 'nist621', cite: 'NIST/SEMATECH e-Handbook §6.2.1–6.2.2', title: 'What is Acceptance Sampling? / Lot Acceptance Sampling Plans', href: 'https://www.itl.nist.gov/div898/handbook/pmc/section2/pmc21.htm', shows: 'Inspect a random sample to accept or reject a lot; defines acceptable quality level, producer’s and consumer’s risk.' },
  minitabC0: { id: 'minitabC0', cite: 'Minitab support page (vendor)', title: 'How do I create an accept on none (C=0) acceptance sampling plan?', href: 'https://support.minitab.com/en-us/minitab/help-and-how-to/quality-and-process-improvement/acceptance-sampling/supporting-topics/create-an-accept-on-none-cequals0-plan/', shows: 'An accept-on-none plan rejects the lot on a single defect; used where zero defects are required.' },
  elkan2001: { id: 'elkan2001', cite: 'Elkan 2001, IJCAI', title: 'The Foundations of Cost-Sensitive Learning', href: 'https://ijcai.org/proceedings/2001/133', shows: 'When errors cost different amounts, decide by expected cost, not by which outcome is most likely.' },
  zellinger2025: { id: 'zellinger2025', cite: 'Zellinger, Thomson 2025, arXiv 2507.03834', title: 'Economic Evaluation of LLMs', href: 'https://arxiv.org/abs/2507.03834', shows: 'Chooses among language models by one dollar figure that includes a price on each mistake; the best choice changes as that price moves.' },
  mohandas2026: { id: 'mohandas2026', cite: 'Mohandas 2026, TMLR', title: 'Chance-Constrained Inference for Hallucination Risk Control in Large Language Models', href: 'https://arxiv.org/abs/2602.01637', shows: 'Bounds the probability of a hallucination in accepted output, instead of lowering the average error.' },
  dawid1979: { id: 'dawid1979', cite: 'Dawid, Skene 1979, JRSS C 28(1)', title: 'Maximum Likelihood Estimation of Observer Error-Rates Using the EM Algorithm', href: 'https://ideas.repec.org/a/bla/jorssc/v28y1979i1p20-28.html', shows: 'Estimates each rater’s error rates even when the true answer is never known.' },
  rogan1978: { id: 'rogan1978', cite: 'Rogan, Gladen 1978, Am J Epidemiol 107(1)', title: 'Estimating prevalence from the results of a screening test', href: 'https://doi.org/10.1093/oxfordjournals.aje.a112510', shows: 'The share of positive tests is not the true rate; correct it with the test’s sensitivity and specificity.' },
  ppi2023: { id: 'ppi2023', cite: 'Angelopoulos et al. 2023, Science (arXiv 2301.09633)', title: 'Prediction-Powered Inference', href: 'https://arxiv.org/abs/2301.09633', shows: 'A small gold set plus many model predictions gives valid intervals, narrower when the model is better.' },
  lee2025: { id: 'lee2025', cite: 'Lee et al. 2025, arXiv 2511.21140', title: 'How to Correctly Report LLM-as-a-Judge Evaluations', href: 'https://arxiv.org/abs/2511.21140', shows: 'Corrects a model judge’s scores with its sensitivity and specificity measured on a human-labelled set, and widens the interval for both sources of error.' },
  zheng2023: { id: 'zheng2023', cite: 'Zheng et al. 2023, NeurIPS Datasets & Benchmarks', title: 'Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena', href: 'https://arxiv.org/abs/2306.05685', shows: 'Strong model judges agree with people over 80% of the time, with position, length and self-enhancement biases.' },
  wataoka2024: { id: 'wataoka2024', cite: 'Wataoka, Takahashi, Ri 2024, arXiv 2410.21819', title: 'Self-Preference Bias in LLM-as-a-Judge', href: 'https://arxiv.org/abs/2410.21819', shows: 'A model judge rates its own kind of text higher, linked to how familiar the text is to it.' },
  panickssery2024: { id: 'panickssery2024', cite: 'Panickssery, Bowman, Feng 2024, arXiv 2404.13076', title: 'LLM Evaluators Recognize and Favor Their Own Generations', href: 'https://arxiv.org/abs/2404.13076', shows: 'Models can recognise their own output, and the more they do, the more they prefer it.' },
  chen2025: { id: 'chen2025', cite: 'Chen et al. 2025, arXiv 2506.02592', title: 'Beyond the Surface: Measuring Self-Preference in LLM Judgments', href: 'https://arxiv.org/abs/2506.02592', shows: 'The DBG score: self-preference measured against gold, so real quality is not mistaken for bias.' },
  churro2025: { id: 'churro2025', cite: 'Semnani et al. 2025, EMNLP (arXiv 2509.19768)', title: 'CHURRO: Making History Readable with an Open-Weight Large Vision-Language Model', href: 'https://arxiv.org/abs/2509.19768', shows: 'CHURRO-DS: 99,491 historical pages with human transcriptions in 46 language clusters, the gold we calibrate the judge on.' },
  holley2009: { id: 'holley2009', cite: 'Holley 2009, D-Lib Magazine 15(3/4)', title: 'How Good Can It Get? Analysing and Improving OCR Accuracy in Large Scale Historic Newspaper Digitisation Programs', href: 'https://www.dlib.org/dlib/march09/holley/03holley.html', shows: 'An engine’s own confidence is not accuracy; only a checked sample gives accuracy.' },
  deng2013: { id: 'deng2013', cite: 'Deng, Xu, Kohavi, Walker 2013, WSDM', title: 'Improving the Sensitivity of Online Controlled Experiments by Utilizing Pre-Experiment Data (CUPED)', href: 'https://exp-platform.com/cuped/', shows: 'Removing the part of the variation that belongs to the unit, not the treatment, halved the sample an experiment needed at Bing.' },
  russo2016: { id: 'russo2016', cite: 'Russo 2016, arXiv 1602.08448', title: 'Simple Bayesian Algorithms for Best Arm Identification', href: 'https://arxiv.org/abs/1602.08448', shows: 'Top-two Thompson sampling: measure the likely best and its closest rival, to find the best with few measurements.' },
  shang2019: { id: 'shang2019', cite: 'Shang et al. 2019, arXiv 1910.10945', title: 'Fixed-Confidence Guarantees for Bayesian Best-Arm Identification', href: 'https://arxiv.org/abs/1910.10945', shows: 'How many measurements top-two Thompson sampling needs before it can stop with a stated confidence.' },
  hong2022: { id: 'hong2022', cite: 'Hong, Kveton, Zaheer, Ghavamzadeh 2022, AISTATS', title: 'Hierarchical Bayesian Bandits', href: 'https://proceedings.mlr.press/v151/hong22c.html', shows: 'Related problems share strength through a common prior; the better the prior, the fewer trials each needs.' },
  karnin2013: { id: 'karnin2013', cite: 'Karnin, Koren, Somekh 2013, ICML', title: 'Almost Optimal Exploration in Multi-Armed Bandits', href: 'https://proceedings.mlr.press/v28/karnin13.html', shows: 'Successive halving: test all options a little, drop the worse half, repeat.' },
  jamieson2016: { id: 'jamieson2016', cite: 'Jamieson, Talwalkar 2016, AISTATS', title: 'Non-stochastic Best Arm Identification and Hyperparameter Optimization', href: 'https://proceedings.mlr.press/v51/jamieson16.html', shows: 'Giving more budget to promising configurations finds a good one much faster than testing all equally.' },
  tiny2024: { id: 'tiny2024', cite: 'Maia Polo et al. 2024, ICML', title: 'tinyBenchmarks: evaluating LLMs with fewer examples', href: 'https://arxiv.org/abs/2402.14992', shows: 'About 100 well-chosen items estimate a model’s score on a benchmark of thousands.' },
  rodriguez2021: { id: 'rodriguez2021', cite: 'Rodriguez et al. 2021, ACL', title: 'Evaluation Examples are not Equally Informative', href: 'https://aclanthology.org/2021.acl-long.346/', shows: 'Test items differ widely in difficulty and in how much they separate good systems from bad.' },
  kossen2021: { id: 'kossen2021', cite: 'Kossen et al. 2021, ICML', title: 'Active Testing: Sample-Efficient Model Evaluation', href: 'https://arxiv.org/abs/2103.05331', shows: 'Choosing which test items to label saves labels, with a correction for the bias the choosing adds.' },
  frugal2023: { id: 'frugal2023', cite: 'Chen, Zaharia, Zou 2023, arXiv 2305.05176', title: 'FrugalGPT', href: 'https://arxiv.org/abs/2305.05176', shows: 'Sending each query to a cheap model first, and on to a dearer one only when needed, matches the best model at a fraction of the cost.' },
  routellm2024: { id: 'routellm2024', cite: 'Ong et al. 2024, arXiv 2406.18665', title: 'RouteLLM: Learning to Route LLMs with Preference Data', href: 'https://arxiv.org/abs/2406.18665', shows: 'A learned router picks a strong or weak model per query.' },
  dekoninck2024: { id: 'dekoninck2024', cite: 'Dekoninck, Baader, Vechev 2024, arXiv 2410.10347', title: 'A Unified Approach to Routing and Cascading for LLMs', href: 'https://arxiv.org/abs/2410.10347', shows: 'Routing and cascading as one scheme; the quality estimate is what matters most.' },
  moslem2026: { id: 'moslem2026', cite: 'Moslem, Kelleher 2026, TMLR (arXiv 2603.04445)', title: 'Dynamic Model Routing and Cascading for Efficient LLM Inference: A Survey', href: 'https://arxiv.org/abs/2603.04445', shows: 'Survey of per-query routing and cascades for the quality-cost trade.' },
  vanstrien2020: { id: 'vanstrien2020', cite: 'van Strien et al. 2020, ICAART', title: 'Assessing the Impact of OCR Quality on Downstream NLP Tasks', href: 'https://www.scitepress.org/Papers/2020/91690', shows: 'OCR errors hurt six downstream tasks, some far more than others.' },
  hill2019: { id: 'hill2019', cite: 'Hill, Hengchen 2019, Digital Scholarship in the Humanities 34(4)', title: 'Quantifying the impact of dirty OCR on historical text analysis', href: 'https://kar.kent.ac.uk/90143', shows: 'Compares OCR with hand-keyed text of the same books to see which research conclusions survive the errors.' },
  fadgi2023: { id: 'fadgi2023', cite: 'FADGI 2023, third edition', title: 'Technical Guidelines for Digitizing Cultural Heritage Materials', href: 'https://www.digitizationguidelines.gov/guidelines/digitize-technical.html', shows: 'US federal digitisation guidance: testing and monitoring are the foundation of a conforming programme (image capture, not OCR).' },
};

export interface Row {
  step: string;
  field: string;
  take: string;
  ours: string;
  refs: string[];
}

/** Borrowed and ours, one row per step of the method. */
export const BORROWED: Row[] = [
  {
    step: '1. One quantity, with floors',
    field: 'Translation quality by error severity (MQM); cost-sensitive decisions; acceptance sampling',
    take: 'Count errors by how bad they are, per 1,000 words. Decide by expected cost. Some defects fail a lot on one occurrence.',
    ours: 'The price of a route and the harm of its errors in one dollar figure per page, for each kind of page. Our weights (0, 1, 3) are lighter than MQM’s (0, 1, 5, 25); no source says which is right.',
    refs: ['lommel2013', 'freitag2021', 'lommel2024', 'elkan2001', 'zellinger2025', 'nist621', 'minitabC0', 'mohandas2026'],
  },
  {
    step: '2. A checked instrument',
    field: 'Evaluation with an imperfect rater or judge',
    take: 'A judge has a measurable miss rate and false-alarm rate; correct the counts with them. Model judges prefer their own kind of text.',
    ours: 'The judge reads text against the page image, and its own model family is also a route it judges, so its self-preference decides whether that route may win.',
    refs: ['dawid1979', 'rogan1978', 'lee2025', 'ppi2023', 'zheng2023', 'wataoka2024', 'panickssery2024', 'chen2025', 'churro2025', 'holley2009'],
  },
  {
    step: '3. A fair comparison',
    field: 'Paired designs and variance reduction in experiments',
    take: 'Take out the variation that belongs to the unit, not to the treatment, and fewer units decide.',
    ours: 'The unit is the book, and books differ more than engines do. Not every rate in the table is paired yet.',
    refs: ['deng2013'],
  },
  {
    step: '4. A rule with a known error rate, then confirm',
    field: 'Best-arm identification; shared priors across related problems',
    take: 'Measure the likely best and its nearest rival; stop when the pick is probably right; borrow strength from similar problems.',
    ours: 'The best route is the cheapest one above a floor, not the highest score, and each label is a paid, noisy judgment.',
    refs: ['russo2016', 'shang2019', 'hong2022'],
  },
  {
    step: '5. Screen small, keep testing',
    field: 'Successive halving; small discriminating test sets; routing and cascades for language models',
    take: 'Prune with cheap rounds; a few well-chosen items separate systems; route work between cheap and dear models.',
    ours: 'Those routers decide per query. We decide per kind of page, because a single page carries a weak quality signal (AUC 0.66).',
    refs: ['karnin2013', 'jamieson2016', 'tiny2024', 'rodriguez2021', 'kossen2021', 'frugal2023', 'routellm2024', 'dekoninck2024', 'moslem2026'],
  },
  {
    step: '6. Report the distribution',
    field: 'OCR quality and its effect on downstream use; digitisation quality assurance',
    take: 'A raw error rate does not say what a reader loses; damage depends on which words are hit. Monitor, do not certify once.',
    ours: 'We measure harm as what a reader of the English would get wrong, and report it with n in books and a date.',
    refs: ['vanstrien2020', 'hill2019', 'holley2009', 'fadgi2023', 'specia2021'],
  },
];

/** Looked for, not opened: left out as evidence. */
export const NOT_VERIFIED: string[] = [
  'ISO 2859-1/-2, ANSI/ASQ Z1.4 and MIL-STD-105 (official pages refused; only search snippets)',
  'The MQM site themqm.org (refused); MQM weights are taken from the two Lommel papers instead',
  'Metamorfoze guidelines, ISO/TS 19264-1, the NARA digitisation quality guide, IMPACT/Succeed and Europeana OCR evaluation reports (not opened or not readable)',
  'Lee and Shen 2018, “Winner’s curse” (KDD): page refused; its findings are not cited',
  'Chiron et al. 2017 (JCDL): the opened page had no abstract; its finding is not cited',
  'Smith and Cordell 2019, research agenda for historical OCR: only the funder’s announcement opened',
  'The winner’s-curse chapter of Kohavi, Tang, Xu 2020: only the publisher’s page opened',
];

export const SEARCH = {
  sourcesOpened: 47,
  queries: 25,
  dates: '2026-11-29 to 2026-11-30',
};
