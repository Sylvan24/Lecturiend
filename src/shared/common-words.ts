/**
 * The 3000 most frequent words of the British National Corpus and of contemporary English, from ECDICT (MIT license).
 * As single words, they are too ambiguous for a term list: "set", "field", "power".
 */
export const COMMON_WORDS = new Set(
  `abandon ability able abortion about above abroad absence absolute absolutely absorb abuse academic accept
  acceptable acceptance access accident accommodation accompany accomplish according account accurate accuse achieve
  achievement acid acknowledge acquire acquisition across act action active activist activity actor actual actually
  ad adapt add addition additional address adequate adjust administration administrative administrator admission
  admit adopt adult advance advanced advantage adventure advertising advice advise adviser advocate affair affect
  afford afraid after afternoon afterwards again against age aged agency agenda agent aggressive ago agree agreement
  agricultural agriculture ah aha ahead aid aim air aircraft airline airport alan album alcohol alexander alive all
  alliance allow allowance ally almost alone along alongside already alright also alter alternative although
  altogether always amazing amendment among amongst amount an analyse analysis analyst analyze ancient and andrew
  andy anger angle angry animal anna anne announce announcement annual another answer anxiety anxious any anybody
  anymore anyone anything anyway anywhere apart apartment apparent apparently appeal appear appearance apple
  application apply appoint appointment appreciate approach appropriate approval approve approximately architect
  architecture area argue argument arise arm armed army around arrange arrangement arrest arrival arrive art arthur
  article artist as aside ask aspect assault assembly assess assessment asset assign assist assistance assistant
  associate association assume assumption assure at athlete athletic atmosphere attach attack attempt attend
  attention attitude attorney attract attractive audience august aunt author authority automatically autumn
  available average avoid award aware awareness away awful aye baby back background bad badly bag bake balance ball
  ban band bank bar barely barrier base baseball basic basically basis basketball bath bathroom battle bay be beach
  bean bear beat beautiful beauty because become bed bedroom beer before begin beginning behave behavior behaviour
  behind being belief believe bell belong below belt ben bench bend beneath benefit beside best bet better between
  beyond bible bid big bike bill billion bind biological bird birth birthday bishop bit black blame blind block
  blood bloody blow blue board boat bob body bomb bond bone book boot border born borrow boss both bother bottle
  bottom boundary bowl box boy brain branch brand breach bread break breakfast breast breath breathe brian brick
  bridge brief briefly bright brilliant bring broad broken brother brown buck budget build building bullet bunch
  burden burn bury bus bush business busy but butter button buy buyer by cabinet cable cake calculate call camera
  camp campaign campus can canal cancer candidate cap capability capable capacity capital captain capture car card
  care career careful carefully carpet carry case cash cast castle cat catalogue catch category cathedral catholic
  cattle cause cease ceiling celebrate celebration celebrity cell center central centre century ceo ceremony certain
  certainly certificate chain chair chairman challenge chamber champion championship chance chancellor change
  channel chapter character characteristic characterize charge charity charles chart cheap check cheek cheese
  chemical cheque chest chicken chief child childhood chip chocolate choice choose chris church cigarette circle
  circuit circumstance cite citizen city civil claim class classic classical classroom clause clean clear clearly
  clerk client climate climb clinic clinical clock close closely closer clothes clothing cloud club coach coal
  coalition coast coat code coffee coin cold colleague collect collection college color colour column combination
  combine come comfort comfortable command commander comment commercial commission commit commitment committee
  common commonly commons communicate communication communist community company compare comparison compensation
  compete competition competitive complain complaint complete completely complex complicated component composition
  comprehensive comprise computer concentrate concentration concept concern concerned concerning concert conclude
  conclusion condition conduct conference confidence confident confine confirm conflict confront confusion congress
  congressional connect connection conscious consciousness consent consequence conservation consider considerable
  considerably consideration consist consistent constant constantly constituency constitute constitution
  constitutional constraint construct construction consult consultant consultation consumer consumption contact
  contain contemporary content context continue continuing continuous contract contrast contribute contribution
  control controversy convention conventional conversation convert conviction convince cook cool cooperation cop
  cope copy corn corner corp corporate corporation correct correspondent corridor cos cost cottage could council
  councillor counselor count counter country countryside county couple course court cousin cover coverage cow craft
  crash crazy cream create creation creative creature credit crew cricket crime criminal crisis criteria criterion
  critic critical criticism criticize crop cross crowd crown crucial cry cultural culture cup currency current
  currently curriculum curtain curve custom customer cut cycle dad daily damage dance danger dangerous dark darkness
  data database date daughter dave david day de dead deaf deal dealer dear death debate debt decade decide decision
  deck declare decline deep deeply deer defeat defence defend defendant defense defensive deficit define definitely
  definition degree delay deliberately delighted deliver delivery demand democracy democrat democratic demonstrate
  demonstration deny department departure depend dependent depending deposit depression depth deputy derive describe
  description desert deserve design designer desire desk desperate despite destroy destruction detail detailed
  detect detective determination determine develop developing development device dialogue diary die diet differ
  difference different difficult difficulty dig digital dimension dining dinner direct direction directly director
  dirt dirty disability disabled disagree disappear disaster discipline discourse discover discovery discuss
  discussion disease dish disk dismiss disorder display dispute distance distant distinct distinction distinguish
  distribute distribution district diverse diversity divide division divorce do doctor document dog dollar domestic
  dominant dominate door double doubt down dozen draft drag drama dramatic draw drawing dream dress drink drive
  driver drop drug dry due duke during dust duty each ear earlier early earn earnings earth easily east eastern easy
  eat economic economics economist economy edge edition editor education educational educator edward effect
  effective effectively efficiency efficient effort eg egg eh eight eighteen eighty either elderly elect election
  electric electricity electronic element elementary eleven eliminate elite elizabeth else elsewhere embrace emerge
  emergency emission emotion emotional emphasis emphasise emphasize empire employ employee employer employment empty
  enable encounter encourage end enemy energy enforcement engage engine engineer engineering enhance enjoy enormous
  enough enquiry ensure enter enterprise entertainment enthusiasm entire entirely entitle entitled entrance entry
  environment environmental episode equal equally equation equipment era erm error escape especially essay essential
  essentially establish establishment estate estimate etc ethnic evaluate evaluation even evening event eventually
  ever every everybody everyone everything everywhere evidence evident evolution evolve exactly examination examine
  example exceed excellent except exception exchange excitement exciting exclude executive exercise exhibition exist
  existence existing expand expansion expect expectation expenditure expense expensive experience experiment expert
  expertise explain explanation explore export expose exposure express expression extend extension extensive extent
  external extra extraordinary extreme extremely eye fabric face facility fact factor factory faculty fade fail
  failure fair fairly faith fall false familiar family famous fan fantasy far farm farmer fashion fast fat fate
  father fault favor favorite favour favourite fear feature feb federal fee feed feel feeling fellow female fence
  festival few fewer fiber fiction field fifteen fifth fifty fig fight figure file fill film final finally finance
  financial find finding fine finger finish fire firm firmly first fish fishing fit five fix fixed flag flat flee
  flight floor flow flower fly focus folk follow following food foot football for force foreign forest forever
  forget form formal formation former formula forth fortune forty forward found foundation founder four fourteen
  fourth frame framework frank free freedom freeze frequency frequently fresh friend friendly from front fruit fuel
  fulfil full fully fun function fund fundamental funding funeral funny furniture further furthermore future gain
  gallery game gang gap garden garlic gas gate gather gay gear gender gene general generally generate generation
  genetic gentle gentleman gently genuine george gesture get giant gift girl give given glad glance glasgow glass
  global gloucester go goal going gold golden golf good goods government governor grab grade gradually graduate
  graham grammar grand grandfather grandmother grant grass grateful gray great greatest greatly green grey ground
  group grow growing growth guarantee guard guardian guess guest guidance guide guideline guilty guitar gun guy ha
  habit hair half hall hand handle hang happen happy hard hardly harry hat hate have he head headquarters health
  healthy hear hearing heart heat heaven heavily heavy height helen hell hello help helpful hence henry her here
  hero herself hey hi hide high highlight highly highway hill him himself hip hire his historian historic historical
  history hit hold holder hole holiday holy home honest honey hong honor honour hope horror horse hospital host hot
  hotel hour house household housing how howard however huge human hundred hunting hurt husband ian ice idea ideal
  identify identity if ignore ii iii ill illegal illness illustrate image imagination imagine immediate immediately
  immigrant immigration impact implement implementation implication imply import importance important impose
  impossible impression impressive improve improvement in incentive inch incident include including income
  incorporate increase increased increasing increasingly indeed independence independent index indicate indication
  individual industrial industry inevitable inevitably infant infection inflation influence inform information
  ingredient initial initially initiative injury inner innocent input inquiry inside insight insist inspector
  inspire install instance instead institute institution instruction instrument insurance intellectual intelligence
  intend intense intention interaction interest interested interesting internal international internet interpret
  interpretation interval intervention interview into introduce introduction invest investigate investigation
  investigator investment investor invite involve involved involvement iron island issue it item its itself iv jack
  jacket jail james jane jean jim job joe john johnson join joint joke jones journal journalist journey joy judge
  judgement judgment juice jump junior jury just justice justify keen keep keith ken key kick kid kill killer kind
  king kingdom kiss kitchen knee knife knock know knowledge kong lab label labor laboratory labour lack lad lady
  lake land landlord landscape lane language large largely last late later latter laugh launch law lawn lawsuit
  lawyer lay layer lead leader leadership leading leaf league lean learn learning least leather leave lecture lee
  leeds left leg legal legislation leisure lend length less lesson let letter level lewis liability liberal library
  licence license lie life lifespan lifetime lift light like likely limit limitation limited line link lip list
  listen literally literary literature little live living load loan local locate location lock long longer look
  loose lord lose loss lost lot lots love lovely lover low lower luck lucky lucy luke lunch machine mad magazine
  magistrate mail main mainly maintain maintenance major majority make maker male man manage management manager
  manner manufacturer manufacturing many map march margaret margin mark market marketing marriage married marry mary
  mask mass massive master match material math matter maximum may maybe mayor me meal mean meaning means meanwhile
  measure measurement meat mechanism media medical medicine medium meet meeting member membership memory mental
  mention merchant mere merely message metal method metre mhm michael middle midland might mike mile military milk
  mill million mind mine minimum minister ministry minor minority minute mirror miss missile mission mistake mix
  mixture mm mode model modern module mom moment monetary money monitor month mood moon moral more moreover morning
  mortgage most mostly mother motion motor mount mountain mouse mouth move movement movie much multiple mum mummy
  murder muscle museum music musical musician must mutual my myself mystery name narrow nation national native
  natural naturally nature near nearby nearly necessarily necessary neck need negative negotiate negotiation
  neighbor neighborhood neighbour neil neither nervous net network never nevertheless new newcastle newly news
  newspaper next nice nick nigel night nine nineteen nineteenth ninety no nobody nod noise none nor normal normally
  northern nose not note nothing notice notion nov novel now nowhere nuclear number numerous nurse object objection
  objective obligation observation observe observer obtain obvious obviously occasion occasional occasionally
  occupation occupy occur ocean oct odd of off offence offense offer office officer official often oh oil okay old
  on once one ongoing onion online only onto ooh open opening opera operate operating operation operator opinion
  opponent opportunity oppose opposite opposition option or order ordinary organisation organise organization
  organize origin original originally other others otherwise ought our ourselves out outcome outline output outside
  outstanding oven over overall overcome overseas owe own owner ownership pace pacific pack package page pain paint
  painting pair palace pale palm pan panel pant paper paragraph parent parish park parking parliament parliamentary
  part participant participate participation particular particularly partly partner partnership party pass passage
  passenger passion past path patient patrick pattern paul pause pay payment peace peak peasant peer penalty pension
  people pepper per perceive percent percentage perception perfect perfectly perform performance perhaps period
  permanent permission permit person personal personality personally personnel perspective persuade peter phase
  phenomenon philip philosophy phone photo photograph phrase physical physician pick picture piece pilot pink pipe
  pit pitch place plain plaintiff plan plane planet planning plant plastic plate platform play player pleasant
  please pleased pleasure plenty plot plus pocket poem poet poetry point police policeman policy political
  politically politician politics poll pollution pool poor pop popular population port portion portrait pose
  position positive possess possession possibility possible possibly post pot potato potential potentially pound
  pour poverty power powerful practical practice practise practitioner pray prayer precise precisely predict prefer
  preference pregnant premise preparation prepare prepared presence present presentation preserve president
  presidential press pressure presumably pretend pretty prevent previous previously price pride priest primarily
  primary prime prince princess principal principle print prior priority prison prisoner private prize probably
  problem procedure proceed proceeding process processing produce producer product production profession
  professional professor profile profit program programme progress project prominent promise promote promotion proof
  proper properly property proportion proposal propose proposed prosecution prosecutor prospect protect protection
  protein protest proud prove provide provided province provision psychological psychology pub public publication
  publish publisher pull pupil purchase pure purely purpose pursue push put qualification qualify quality quantity
  quarter queen question quick quickly quiet quietly quit quite quote qv race racial radical radio rail railway rain
  raise range rank rapid rapidly rare rarely rate rather rating ratio raw reach react reaction read reader readily
  reading ready real realise reality realize really reason reasonable reasonably recall receive recent recently
  reception recession recipe reckon recognise recognition recognize recommend recommendation record recording
  recover recovery red reduce reduction ref refer reference reflect reflection reform refugee refuse regard
  regarding regardless regime region regional register regular regularly regulation reinforce reject relate related
  relation relationship relative relatively relax release relevant relief religion religious rely remain remaining
  remark remarkable remember remind remote remove rent repair repeat replace replacement reply report reporter
  represent representation representative republic republican reputation request require requirement research
  researcher reserve resident residential resign resist resistance resolution resolve resort resource respect
  respectively respond respondent response responsibility responsible rest restaurant restore restrict restriction
  result retain retire retirement return reveal revenue review revolution reward rice rich richard rid ride right
  ring rise risk river road rock roger role roll roof room root rose rough roughly round route routine row royal rub
  rugby rule run rural rush ruth sad safe safety sail sake salad salary sale sales salt same sample sand satellite
  satisfaction satisfied satisfy sauce save saving say scale scared scenario scene schedule scheme scholar school
  science scientific scientist scope score scott scream screen sea search season seat second secondary secondly
  secret secretary section sector secure security see seed seek seem segment seize select selection self sell senate
  senator send senior sense sensible sensitive sentence separate sept sequence sergeant series serious seriously
  servant serve service session set setting settle settlement seven seventy several severe sex sexual shade shadow
  shake shall shape share shareholder sharp she sheep sheet shelf shell shelter shift ship shirt shock shoe shoot
  shooting shop shopping short shortly shot should shoulder shout show shrug shut sick side sight sign signal
  significance significant significantly silence silent silly silver similar similarly simon simple simply since
  sing singer single sink sir sister sit site situation six sixteen sixty size skill skin sky slave sleep slide
  slight slightly slip slow slowly small smart smell smile smith smoke smooth snap snow so social socialist society
  soft software soil solar soldier solicitor solid solution solve some somebody somehow someone something sometimes
  somewhat somewhere son song soon sorry sort soul sound soup source south southern space speak speaker special
  specialist species specific specifically specify speech speed spend spending spin spirit spiritual split spokesman
  sport spot spread spring squad square squeeze stability stable staff stage stair stairs stake stand standard
  standing star stare start state statement station statistics status statutory stay steady steal steam steel step
  stephen steve stick still stir stock stomach stone stop storage store storm story straight strain strange stranger
  strategic strategy stream street strength strengthen stress stretch strike string strip strong strongly structural
  structure struggle student studio study stuff stupid style subject submit subsequent subsequently substance
  substantial succeed success successful successfully such sudden suddenly suffer sufficient sufficiently sugar
  suggest suggestion suicide suit suitable sum summary summer summit sun super supplier supply support supporter
  suppose supposed supreme sure surely surface surgery surprise surprised surprising surprisingly surround survey
  survival survive suspect sustain sweep sweet swim swing switch symbol symptom system table tablespoon tackle tail
  take tale talent talk tall tank tap tape target task taste tax taylor tea teach teacher teaching team tear
  teaspoon technical technique technology teen teenager telephone telescope television tell temperature temporary
  ten tenant tend tendency tennis tension term terms terrible territory terror terrorism terrorist test testify
  testimony testing text than thank thanks that thatcher the theater theatre their them theme themselves then
  theoretical theory therapy there thereby therefore these they thick thin thing think thinking third thirty this
  those though thought thousand threat threaten three throat through throughout throw thus ticket tie tight till tim
  timber time tin tiny tip tire tired tissue title to today together tom tomato tomorrow tone tongue tonight tony
  too tool tooth top topic toss total totally touch tough tour tourist tournament toward towards tower town toy
  trace track trade trading tradition traditional traffic tragedy trail train training transaction transfer
  transform transition translate transport transportation travel treasury treat treatment treaty tree tremendous
  trend trial tribe trip troop trouble trousers truck true truly trust truth try tube tunnel turn turnover twelve
  twenty twice twin two type typical typically ultimate ultimately unable uncertainty uncle under understand
  understanding undertake unemployed unemployment unfortunately union unique unit united unity universal universe
  university unknown unless unlike unlikely until unusual up upon upper urban urge us use used useful user usual
  usually utility vacation valley valuable value variable variation variety various vary vast vegetable vehicle
  venture version very vessel veteran via victim victoria victory video view viewer village violate violation
  violence violent virtually virtue virus visible vision visit visitor visual vital voice volume voluntary volunteer
  vote voter vs vulnerable wage wait wake walk wall want war ward warm warn warning wash waste watch water wave way
  we weak weakness wealth weapon wear weather wedding week weekend weigh weight welcome welfare well west western
  wet what whatever wheel when whenever where whereas whether which while whilst whisper white who whole whom whose
  why wide widely widespread wife wild will william williams willing wilson win wind window wine wing winner winter
  wipe wire wisdom wish with withdraw within without witness woman wonder wonderful wood wooden word work worker
  working works workshop world worried worry worth would wrap write writer writing written wrong yard yeah year yell
  yellow yes yesterday yet yield york you young your yours yourself youth zealand zone`.split(/\s+/)
)
