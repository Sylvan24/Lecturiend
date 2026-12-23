import type { GlossaryTerm } from './types'

/**
 * Starter glossaries (English -> Simplified Chinese). They hold terms that a
 * general model tends to mishear, or that have one fixed translation in
 * textbooks but another in everyday language ("recall", "ring", "stress").
 */
const parse = (s: string): GlossaryTerm[] =>
  s
    .split('\n')
    .flatMap((l) => l.split(';'))
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const [src, tgt] = x.split('=')
      return { src: src.trim(), tgt: tgt.trim() }
    })

export const BUILTIN_GLOSSARIES: { id: string; name: string; terms: GlossaryTerm[] }[] = [
  {
    id: 'cs',
    name: '计算机科学与人工智能 / Computer science and AI',
    terms: parse(`
      backpropagation=反向传播; gradient descent=梯度下降; stochastic gradient descent=随机梯度下降; overfitting=过拟合; underfitting=欠拟合
      regularization=正则化; dropout=随机失活; batch normalization=批归一化; learning rate=学习率; loss function=损失函数; cross entropy=交叉熵
      recall=召回率; precision=精确率; F1 score=F1 分数; attention mechanism=注意力机制; self-attention=自注意力; transformer=Transformer; embedding=嵌入
      token=词元; tokenizer=分词器; fine-tuning=微调; pre-training=预训练; zero-shot=零样本; few-shot=少样本; reinforcement learning=强化学习
      policy gradient=策略梯度; convolutional neural network=卷积神经网络; recurrent neural network=循环神经网络; activation function=激活函数
      hyperparameter=超参数; inference=推理; ablation study=消融实验; ground truth=真实标签; downstream task=下游任务; latent space=潜空间
      hash table=哈希表; linked list=链表; binary search tree=二叉搜索树; heap=堆; stack=栈; queue=队列; breadth-first search=广度优先搜索
      depth-first search=深度优先搜索; dynamic programming=动态规划; greedy algorithm=贪心算法; divide and conquer=分治; amortized=均摊
      time complexity=时间复杂度; NP-complete=NP 完全; big O notation=大 O 记号; recursion=递归; pointer=指针; garbage collection=垃圾回收
      race condition=竞态条件; deadlock=死锁; mutex=互斥锁; semaphore=信号量; virtual memory=虚拟内存; page table=页表; cache coherence=缓存一致性
      thread=线程; process=进程; scheduler=调度器; system call=系统调用; compiler=编译器; parser=语法分析器; abstract syntax tree=抽象语法树
      type inference=类型推断; closure=闭包; polymorphism=多态; inheritance=继承; encapsulation=封装; throughput=吞吐量; load balancing=负载均衡
      consensus protocol=共识协议; sharding=分片; primary key=主键; foreign key=外键; normalization=范式化; public key=公钥; handshake=握手`)
  },
  {
    id: 'math',
    name: '数学与统计 / Mathematics and statistics',
    terms: parse(`
      eigenvalue=特征值; eigenvector=特征向量; determinant=行列式; matrix=矩阵; rank=秩; null space=零空间; column space=列空间; kernel=核
      linear independence=线性无关; basis=基; span=张成空间; orthogonal=正交; inner product=内积; norm=范数; vector space=向量空间
      singular value decomposition=奇异值分解; positive definite=正定; trace=迹; transpose=转置; field=域; ring=环; group=群; subgroup=子群
      normal subgroup=正规子群; quotient group=商群; homomorphism=同态; isomorphism=同构; ideal=理想; abelian=阿贝尔; coset=陪集
      derivative=导数; partial derivative=偏导数; chain rule=链式法则; integral=积分; integration by parts=分部积分; limit=极限; series=级数
      power series=幂级数; Taylor series=泰勒级数; converge=收敛; diverge=发散; uniform convergence=一致收敛; continuity=连续性
      open set=开集; closed set=闭集; compact=紧; manifold=流形; metric space=度量空间; topology=拓扑; measure=测度; sigma-algebra=σ-代数
      ordinary differential equation=常微分方程; partial differential equation=偏微分方程; gradient=梯度; divergence=散度; curl=旋度; Jacobian=雅可比矩阵
      Hessian=黑塞矩阵; Lagrange multiplier=拉格朗日乘子; lemma=引理; corollary=推论; proposition=命题; proof by contradiction=反证法
      proof by induction=归纳法证明; random variable=随机变量; expected value=期望值; variance=方差; standard deviation=标准差; covariance=协方差
      probability density function=概率密度函数; cumulative distribution function=累积分布函数; normal distribution=正态分布; Bernoulli=伯努利; Poisson=泊松
      central limit theorem=中心极限定理; law of large numbers=大数定律; null hypothesis=原假设; p-value=p 值; confidence interval=置信区间
      maximum likelihood=最大似然; prior=先验; posterior=后验; Markov chain=马尔可夫链; martingale=鞅; linear regression=线性回归; heteroskedasticity=异方差`)
  },
  {
    id: 'eng',
    name: '物理与工程 / Physics and engineering',
    terms: parse(`
      stress=应力; strain=应变; shear stress=剪应力; Young's modulus=杨氏模量; yield strength=屈服强度; tensile strength=抗拉强度; fatigue=疲劳
      creep=蠕变; buckling=屈曲; bending moment=弯矩; moment of inertia=转动惯量; torque=扭矩; angular momentum=角动量; momentum=动量
      truss=桁架; beam=梁; cantilever=悬臂梁; finite element=有限元; boundary condition=边界条件; boundary layer=边界层; laminar flow=层流
      turbulent flow=湍流; Reynolds number=雷诺数; viscosity=黏度; Navier-Stokes=纳维-斯托克斯; Bernoulli's equation=伯努利方程; entropy=熵
      enthalpy=焓; heat capacity=热容; adiabatic=绝热; isothermal=等温; heat exchanger=换热器; Carnot cycle=卡诺循环; convection=对流
      thermal conductivity=热导率; capacitor=电容器; inductor=电感器; impedance=阻抗; reactance=电抗; resistor=电阻器; transistor=晶体管
      operational amplifier=运算放大器; MOSFET=MOSFET; diode=二极管; gain=增益; bandwidth=带宽; feedback loop=反馈回路; transfer function=传递函数
      Laplace transform=拉普拉斯变换; Fourier transform=傅里叶变换; Bode plot=伯德图; PID controller=PID 控制器; steady state=稳态
      transient response=瞬态响应; damping ratio=阻尼比; natural frequency=固有频率; resonance=共振; signal-to-noise ratio=信噪比
      sampling theorem=采样定理; aliasing=混叠; Nyquist frequency=奈奎斯特频率; modulation=调制; duty cycle=占空比; three-phase=三相
      wave function=波函数; Schrödinger equation=薛定谔方程; Hamiltonian=哈密顿量; Lagrangian=拉格朗日量; superposition=叠加; entanglement=纠缠
      spin=自旋; magnetic flux=磁通量; electric field=电场; Gauss's law=高斯定律; Maxwell's equations=麦克斯韦方程组; dielectric=电介质
      semiconductor=半导体; band gap=带隙; lattice=晶格; annealing=退火; alloy=合金; tolerance=公差; machining=机械加工`)
  },
  {
    id: 'med',
    name: '医学与生命科学 / Medicine and life sciences',
    terms: parse(`
      myocardial infarction=心肌梗死; hypertension=高血压; hypotension=低血压; tachycardia=心动过速; bradycardia=心动过缓; arrhythmia=心律失常
      atrial fibrillation=心房颤动; heart failure=心力衰竭; ischemia=缺血; thrombosis=血栓形成; embolism=栓塞; stroke=脑卒中; aneurysm=动脉瘤
      edema=水肿; dyspnea=呼吸困难; pneumonia=肺炎; COPD=慢性阻塞性肺疾病; asthma=哮喘; sepsis=脓毒症; inflammation=炎症; lesion=病变
      benign=良性; malignant=恶性; metastasis=转移; carcinoma=癌; lymphoma=淋巴瘤; biopsy=活检; prognosis=预后; diagnosis=诊断
      differential diagnosis=鉴别诊断; etiology=病因; pathogenesis=发病机制; comorbidity=合并症; contraindication=禁忌证; adverse effect=不良反应
      half-life=半衰期; bioavailability=生物利用度; pharmacokinetics=药代动力学; pharmacodynamics=药效学; agonist=激动剂; antagonist=拮抗剂
      receptor=受体; ligand=配体; enzyme=酶; substrate=底物; cofactor=辅因子; mitochondria=线粒体; endoplasmic reticulum=内质网
      Golgi apparatus=高尔基体; cytoplasm=细胞质; nucleus=细胞核; ribosome=核糖体; transcription=转录; translation=翻译; replication=复制
      messenger RNA=信使 RNA; promoter=启动子; intron=内含子; exon=外显子; allele=等位基因; genotype=基因型; phenotype=表型; heterozygous=杂合
      homozygous=纯合; polymerase chain reaction=聚合酶链式反应; CRISPR=CRISPR; plasmid=质粒; apoptosis=细胞凋亡; mitosis=有丝分裂; meiosis=减数分裂
      action potential=动作电位; synapse=突触; neurotransmitter=神经递质; axon=轴突; dendrite=树突; hippocampus=海马体; cortex=皮层
      antibody=抗体; antigen=抗原; T cell=T 细胞; cytokine=细胞因子; insulin=胰岛素; glucagon=胰高血糖素; homeostasis=稳态; glomerulus=肾小球
      nephron=肾单位; placebo=安慰剂; randomized controlled trial=随机对照试验; double-blind=双盲; odds ratio=比值比; hazard ratio=风险比`)
  },
  {
    id: 'econ',
    name: '经济与商科 / Economics and business',
    terms: parse(`
      elasticity=弹性; marginal cost=边际成本; marginal utility=边际效用; opportunity cost=机会成本; comparative advantage=比较优势
      consumer surplus=消费者剩余; deadweight loss=无谓损失; externality=外部性; public good=公共物品; moral hazard=道德风险
      adverse selection=逆向选择; Nash equilibrium=纳什均衡; price discrimination=价格歧视; monopoly=垄断; oligopoly=寡头垄断
      gross domestic product=国内生产总值; inflation=通货膨胀; deflation=通货紧缩; fiscal policy=财政政策; monetary policy=货币政策
      quantitative easing=量化宽松; aggregate demand=总需求; Phillips curve=菲利普斯曲线; purchasing power parity=购买力平价; liquidity=流动性
      present value=现值; net present value=净现值; discount rate=贴现率; internal rate of return=内部收益率; bond yield=债券收益率; equity=股权
      derivative=衍生品; option=期权; futures=期货; hedge=对冲; arbitrage=套利; beta=贝塔系数; capital structure=资本结构; leverage=杠杆
      balance sheet=资产负债表; income statement=利润表; cash flow=现金流; depreciation=折旧; amortization=摊销; accounts receivable=应收账款
      goodwill=商誉; accrual=应计; instrumental variable=工具变量; difference-in-differences=双重差分; panel data=面板数据; endogeneity=内生性`)
  },
  {
    id: 'chem',
    name: '化学与材料 / Chemistry and materials',
    terms: parse(`
      covalent bond=共价键; ionic bond=离子键; hydrogen bond=氢键; van der Waals=范德华; electronegativity=电负性; valence electron=价电子
      orbital=轨道; hybridization=杂化; oxidation=氧化; reduction=还原; redox=氧化还原; catalyst=催化剂; activation energy=活化能
      equilibrium constant=平衡常数; Le Chatelier's principle=勒夏特列原理; Gibbs free energy=吉布斯自由能; rate law=速率定律; buffer=缓冲溶液
      titration=滴定; molarity=摩尔浓度; mole=摩尔; stoichiometry=化学计量; solvent=溶剂; solute=溶质; precipitate=沉淀; electrolyte=电解质
      anode=阳极; cathode=阴极; nucleophile=亲核试剂; electrophile=亲电试剂; leaving group=离去基团; carbocation=碳正离子; chirality=手性
      enantiomer=对映异构体; stereoisomer=立体异构体; alkane=烷烃; alkene=烯烃; alkyne=炔烃; aromatic=芳香; ester=酯; ketone=酮; aldehyde=醛
      amine=胺; carboxylic acid=羧酸; polymer=聚合物; monomer=单体; ligand=配体; spectroscopy=光谱学; NMR=核磁共振; mass spectrometry=质谱
      chromatography=色谱法; X-ray diffraction=X 射线衍射; crystal structure=晶体结构; phase diagram=相图; grain boundary=晶界; dislocation=位错`)
  }
]
