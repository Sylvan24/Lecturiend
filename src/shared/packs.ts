/** Bilingual term lists that can be downloaded from their publishers. None of them is part of the application. */
export interface TermPack {
  id: string
  zh: string
  en: string
  /** Files that are merged into one list; the first entry of a term takes precedence. */
  files: { url: string; bytes: number }[]
  format: 'naer' | 'ecdict' | 'ai'
  /** Subject label within a general dictionary. */
  label?: string
  publisher: { zh: string; en: string }
  /** Page of the publisher with the description and the license. */
  page: string
  license: string
}

/**
 * Academic terms of the National Academy for Educational Research (Taiwan), published as open data. Only lists with a
 * separate column for the terms used in mainland China are included.
 */
const naer = (id: string, zh: string, en: string, sets: [id: number, file: string, bytes: number][]): TermPack => ({
  id,
  zh,
  en,
  files: sets.map(([, file, bytes]) => ({ url: 'https://opendata.naer.edu.tw/' + encodeURI('學術名詞/' + file), bytes })),
  format: 'naer',
  publisher: { zh: '台湾教育研究院开放数据', en: 'NAER open data' },
  page: `https://data.gov.tw/dataset/${sets[0][0]}`,
  license: 'OGDL-Taiwan-1.0'
})

const ECDICT = '39cfb9672c0906b63569e0453c2e6abfb9ab182a'
const ecdict = (id: string, zh: string, en: string, label: string): TermPack => ({
  id,
  zh,
  en,
  files: [{ url: `https://raw.githubusercontent.com/skywind3000/ECDICT/${ECDICT}/ecdict.csv`, bytes: 66009548 }],
  format: 'ecdict',
  label,
  publisher: { zh: 'ECDICT 英汉词典', en: 'ECDICT dictionary' },
  page: 'https://github.com/skywind3000/ECDICT',
  license: 'MIT'
})

export const TERM_PACKS: TermPack[] = [
  {
    id: 'ai',
    zh: '人工智能',
    en: 'Artificial intelligence',
    files: [{
      url: 'https://raw.githubusercontent.com/jiqizhixin/Artificial-Intelligence-Terminology-Database/d4ec80fd9cbca95e77da47c91aaba8c9b6797620/data/All.md',
      bytes: 184238
    }],
    format: 'ai',
    publisher: { zh: '机器之心术语库', en: 'Synced terminology database' },
    page: 'https://github.com/jiqizhixin/Artificial-Intelligence-Terminology-Database',
    license: 'CC BY-NC-SA 4.0'
  },
  naer('math', '数学', 'Mathematics', [
    [15445, '國家教育研究院-數學名詞-兩岸數學學術名詞.csv', 505262],
    [15444, '國家教育研究院-數學名詞-兩岸中小學教科書學術名詞.csv', 60821]
  ]),
  naer('physics', '物理学', 'Physics', [
    [15274, '國家教育研究院-兩岸對照名詞-物理學學術名詞.csv', 52330],
    [15318, '國家教育研究院-物理學名詞-兩岸中小學教科書學術名詞.csv', 52388]
  ]),
  naer('chemistry', '化学与化工', 'Chemistry', [
    [15160, '國家教育研究院-化學名詞-兩岸化學名詞.csv', 834408],
    [15270, '國家教育研究院-兩岸對照名詞-化學化工學術名詞.csv', 104553],
    [15159, '國家教育研究院-化學名詞-兩岸中小學教科書學術名詞.csv', 117560]
  ]),
  naer('computing', '计算机与通信', 'Computing and communications', [
    [15275, '國家教育研究院-兩岸對照名詞-計算機學術名詞.csv', 115146],
    [15406, '國家教育研究院-資訊名詞-兩岸中小學教科書學術名詞.csv', 72766],
    [15284, '國家教育研究院-兩岸對照名詞-通信學術名詞.csv', 36977]
  ]),
  naer('biology', '生命科学', 'Life sciences', [
    [15214, '國家教育研究院-生命科學名詞-兩岸中小學教科書名詞.csv', 223961],
    [15283, '國家教育研究院-兩岸對照名詞-動物學術名詞.csv', 105604],
    [15285, '國家教育研究院-兩岸對照名詞-植物學術名詞.csv', 78659]
  ]),
  naer('tcm', '中医学', 'Traditional Chinese medicine', [
    [15269, '國家教育研究院-兩岸對照名詞-中醫學術名詞.csv', 80836]
  ]),
  naer('mechanical', '机械工程', 'Mechanical engineering', [
    [15448, '國家教育研究院-機械名詞-兩岸機械學術名詞.csv', 275189],
    [15291, '國家教育研究院-兩岸對照名詞-機械學術名詞.csv', 253429]
  ]),
  naer('electrical', '电工与电力', 'Electrical and power engineering', [
    [15417, '國家教育研究院-電工學名詞-兩岸電工學學術名詞.csv', 364145],
    [15414, '國家教育研究院-電力學名詞-兩岸電力學學術名詞.csv', 535067]
  ]),
  naer('materials', '材料科学', 'Materials science', [
    [15263, '國家教育研究院-材料科學名詞-兩岸材料科學學術名詞.csv', 775743]
  ]),
  naer('geography', '地理与测绘', 'Geography and surveying', [
    [15253, '國家教育研究院-地理學名詞-兩岸地理學學術名詞.csv', 279031],
    [15252, '國家教育研究院-地理學名詞-兩岸中小學教科書學術名詞.csv', 98248],
    [15271, '國家教育研究院-兩岸對照名詞-地理學學術名詞.csv', 11233],
    [15286, '國家教育研究院-兩岸對照名詞-測繪學學術名詞.csv', 6699]
  ]),
  naer('earth', '地质与大气科学', 'Geology and atmospheric science', [
    [15249, '國家教育研究院-地球科學名詞-兩岸中小學教科書學術名詞.csv', 54163],
    [15272, '國家教育研究院-兩岸對照名詞-地質學學術名詞.csv', 47754],
    [15268, '國家教育研究院-兩岸對照名詞-大氣科學學術名詞.csv', 42455]
  ]),
  naer('marine', '海洋科学', 'Marine science', [
    [15342, '國家教育研究院-海洋科學名詞-兩岸海洋科學學術名詞.csv', 924062],
    [15277, '國家教育研究院-兩岸對照名詞-海洋學術名詞.csv', 17054]
  ]),
  naer('ecology', '生态与环境', 'Ecology and environment', [
    [15247, '國家教育研究院-生態學名詞-兩岸生態學學術名詞.csv', 392072],
    [15292, '國家教育研究院-兩岸對照名詞-環境保護學術名詞.csv', 22285]
  ]),
  naer('management', '管理学与商科', 'Management and business', [
    [15440, '國家教育研究院-管理學學術名詞.csv', 1057195]
  ]),
  naer('aerospace', '航空与航天', 'Aerospace', [
    [15281, '國家教育研究院-兩岸對照名詞-航空學術名詞.csv', 33422],
    [15280, '國家教育研究院-兩岸對照名詞-航天學術名詞.csv', 61016]
  ]),
  naer('agriculture', '农林牧渔', 'Agriculture and forestry', [
    [15287, '國家教育研究院-兩岸對照名詞-農業學術名詞.csv', 73487],
    [15278, '國家教育研究院-兩岸對照名詞-畜牧學術名詞.csv', 47723],
    [15273, '國家教育研究院-兩岸對照名詞-林學學術名詞.csv', 13271],
    [15288, '國家教育研究院-兩岸對照名詞-漁業水產學術名詞.csv', 26820]
  ]),
  naer('music', '音乐', 'Music', [
    [15276, '國家教育研究院-兩岸對照名詞-音樂學術名詞.csv', 172012]
  ]),
  ecdict('medicine', '医学', 'Medicine', '医'),
  ecdict('law', '法学', 'Law', '法'),
  ecdict('economics', '经济学与金融', 'Economics and finance', '经')
]
