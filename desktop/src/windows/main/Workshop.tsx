import { useEffect, useState } from 'react';
import type { PixelCue, PixelState } from '../../shared/protocol';
import './workshop.css';

type WorkState = Exclude<PixelState, 'IDLE' | 'DISCUSSING'>;

const STATE_LABELS = {
  DELEGATING: '正在委派',
  READING: '正在阅读',
  CODING: '正在修改',
  RUNNING_CMD: '正在运行命令',
  WAITING_APPROVAL: '等待授权',
  CELEBRATE: '工作已完成',
  ERROR_ALERT: '执行异常',
  VERDICT_SPEAKING: '正在报告结果',
} satisfies Record<WorkState, string>;

export interface WorkshopStatus {
  session?: string;
  project?: string;
  pixel?: PixelCue;
  connected: boolean;
  speaking?: string;
  approval?: () => void;
}

export function useWorkshopStage({ session, pixel, connected, speaking }: WorkshopStatus, hovered: boolean) {
  const current = connected && session && pixel && pixel.pixel_state !== 'IDLE' && pixel.pixel_state !== 'DISCUSSING'
    ? { session, state: pixel.pixel_state } : undefined;
  const active = current?.state;
  const [recent, setRecent] = useState<{ session: string; state: WorkState }>();
  const resting = !active && connected && recent?.session === session ? recent?.state : undefined;

  useEffect(() => {
    if (!connected || !session) { setRecent(undefined); return; }
    if (active) { setRecent({ session, state: active }); return; }
    if (!resting || hovered || speaking) return;
    const timer = window.setTimeout(() => {
      setRecent(previous => previous?.session === session ? undefined : previous);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [active, connected, hovered, resting, session, speaking]);

  return active ? { state: active, resting: false } : resting ? { state: resting, resting: true } : undefined;
}

function WorkshopRoom() {
  return <g>
    <path fill="var(--ws-wall)" d="M0 0H256V300H0Z" />
    <path fill="var(--ws-rafter)" d="M0 0H256V24H0ZM0 226H256V300H0Z" />
    <path fill="var(--ws-beam)" d="M0 16H256V20H0ZM0 224H256V230H0ZM0 266H256V269H0ZM0 286H256V289H0Z" />
    <path fill="var(--ws-stone)" d="M14 26H32V220H14ZM221 26H241V220H221ZM9 26H37V35H9ZM216 26H246V35H216ZM9 214H37V224H9ZM216 214H246V224H216Z" />
    <path fill="var(--ws-mortar)" d="M14 54H32V56H14ZM14 80H32V82H14ZM14 106H32V108H14ZM14 132H32V134H14ZM14 158H32V160H14ZM14 184H32V186H14ZM221 54H241V56H221ZM221 80H241V82H221ZM221 106H241V108H221ZM221 132H241V134H221ZM221 158H241V160H221ZM221 184H241V186H221Z" />
    <path fill="var(--ws-window-frame)" d="M44 120V58H48V45H56V35H68V30H99V35H111V45H119V58H123V120Z" />
    <path fill="var(--ws-sky)" d="M50 117V61H54V48H62V40H72V36H95V40H105V48H113V61H117V117Z" />
    <path fill="var(--ws-sun)" d="M87 51H99V54H102V66H99V69H87V66H84V54H87Z" />
    <path fill="var(--ws-hill-far)" d="M50 85H58V82H65V78H71V76H82V79H89V84H101V82H108V79H117V117H50Z" />
    <path fill="var(--ws-hill-near)" d="M50 94H59V96H72V99H81V98H92V95H108V91H117V117H50Z" />
    <path fill="var(--ws-window-frame)" d="M81 35H86V118H81ZM49 81H118V85H49Z" />
    <path fill="var(--ws-brass)" d="M39 116H128V121H39Z" />
    <path fill="var(--ws-beam)" d="M42 121H125V127H42Z" />
    <path fill="var(--ws-sun)" opacity=".12" d="M51 127H116V138H126V150H142V162H153V174H166V187H181V200H193V213H207V226H221V243H141V231H129V219H116V207H105V194H92V181H82V169H71V156H61V144H51Z" />
    <path fill="var(--ws-beam)" d="M150 61H217V67H150ZM158 97H215V103H158ZM151 67H156V73H151ZM210 67H215V73H210ZM162 103H167V109H162ZM207 103H212V109H207Z" />
    <path fill="var(--ws-brass)" d="M154 59H216V61H154ZM159 95H214V97H159Z" />
    <path fill="#819d97" d="M161 46H169V49H172V59H158V49H161ZM184 81H190V84H193V95H181V84H184Z" />
    <path fill="#bd835c" d="M178 43H183V59H178ZM184 40H189V59H184ZM190 46H195V59H190ZM201 83H209V95H201Z" />
    <path fill="#d5ae73" d="M163 82H165V79H173V82H175V95H163Z" />
    <path fill="var(--ws-mortar)" d="M140 35H158V37H140ZM203 118H220V120H203ZM139 116H151V118H139ZM35 150H48V152H35ZM208 205H221V207H208Z" />
    <path fill="#201c2b" opacity=".46" d="M23 237H58V232H203V238H234V245H218V251H40V246H23Z" />
    <path fill="var(--ws-brass)" opacity=".36" d="M78 245H187V247H78ZM90 251H175V253H90ZM105 258H159V260H105Z" />
  </g>;
}

function Workbench({ state }: { state: PixelState }) {
  return <g>
    <path fill="#2a2430" d="M49 177H205V191H199V234H187V196H68V234H56V191H49Z" />
    <path fill="#7c513d" d="M52 176H202V190H197V219H190V194H65V219H59V190H52Z" />
    <path fill="#bc8555" d="M48 175H206V180H48ZM58 182H196V186H58ZM62 193H72V203H62ZM183 193H193V203H183Z" />
    <path fill="#e6b774" d="M53 173H201V176H53Z" />
    <path fill="#3b2b34" d="M76 191H179V202H76Z" />
    <path fill="#cca269" d="M87 194H97V196H87ZM122 194H132V196H122ZM158 194H168V196H158Z" />
    <path fill="#302833" d="M57 133H110V137H115V167H111V171H92V175H76V171H60V167H56V137H57Z" />
    <path fill="#996a46" d="M60 134H110V139H113V166H109V169H60V166H58V139H60Z" />
    <path fill="#d5a571" d="M62 136H108V139H62ZM60 163H69V166H60ZM105 163H111V166H105Z" />
    <path fill="#21373b" d="M64 142H106V161H64Z" />
    <path fill="#315556" d="M66 143H104V146H66ZM66 158H104V160H66Z" />
    {state === 'RUNNING_CMD' ? <g className="workshop-flicker" fill="var(--ws-lamp)">
      <path d="M70 148H75V150H77V153H75V155H70V153H73V150H70ZM80 154H93V156H80Z" />
    </g> : <path fill="var(--ws-lamp)" d="M83 145H87V149H91V153H87V157H83V153H79V149H83Z" />}
    <path fill="#b38256" d="M73 172H96V175H73ZM62 168H72V171H62Z" />
    <path fill="#e1c78e" d="M49 168H64V170H61V173H48V170H49Z" />
    <path fill="#af7c59" d="M94 168H108V171H113V174H92V170H94Z" />
  </g>;
}

function Attendants({ state }: { state: PixelState }) {
  return <g>
    <path fill="#2e2630" d="M119 157H128V173H121V175H111V171H115V164H119ZM153 155H160V160H165V169H170V175H158V171H153Z" />
    <path fill="#292632" d="M121 151V146H126V140H135V137H149V140H155V146H160V163H156V169H152V174H128V170H123V164H120V151Z" />
    <path fill="#a8724a" d="M124 149H129V143H136V140H148V143H153V148H157V163H153V169H129V165H124Z" />
    <path fill="#e6b06c" d="M129 144H137V141H148V144H153V147H146V149H128V154H124V149H129Z" />
    <path fill="#5b4440" d="M129 154H152V166H129ZM119 158H123V165H119ZM158 158H162V165H158Z" />
    <path fill="#273739" d="M132 155H149V163H132Z" />
    <path fill="var(--ws-lamp)" d="M134 157H138V160H134ZM143 157H147V160H143Z" />
    <path fill="#f1c783" d="M139 136V132H141V129H146V132H143V138H139Z" />
    <path fill="#211f2c" d="M175 149V140H179V133H185V128H200V132H207V137H212V152H207V162H204V173H212V175H168V172H172V163H176V155H173V149Z" />
    <path fill="#516280" d="M177 157H204V164H208V173H172V164H177Z" />
    <path fill="#304255" d="M180 164H187V173H177V169H180ZM199 165H205V173H198Z" />
    <path fill="#d9ae73" d="M191 162H196V166H191Z" />
    <path fill="#d9aa8b" d="M182 142H204V152H201V157H196V160H189V156H184V151H181V146H182Z" />
    <path fill="#c3d0dc" d="M178 139H181V134H187V130H199V133H205V137H209V149H205V145H200V141H197V143H190V147H185V151H181V145H178Z" />
    <path fill="#edf3ed" d="M183 136H189V131H198V134H204V138H195V137H191V141H187V145H181V140H183Z" />
    <path fill="#604f61" d="M187 150H190V152H187ZM198 149H201V151H198Z" />
    {state === 'WAITING_APPROVAL' ? <g className="workshop-placard">
      <path fill="#392934" d="M113 121H143V125H147V144H143V147H131V162H126V147H113V144H109V125H113Z" />
      <path fill="#f1c374" d="M114 124H142V127H144V142H141V144H115V141H112V127H114ZM127 144H130V161H127Z" />
      <path fill="#8c573e" d="M126 127H131V135H129V138H127V135H126ZM127 140H130V142H127Z" />
    </g> : null}
  </g>;
}

function WorkshopAction({ state }: { state: PixelState }) {
  if (state === 'DELEGATING') return <g className="workshop-dispatch">
    <path fill="#5c443b" d="M153 152H171V155H173V163H170V167H151V164H149V155H153Z" />
    <path fill="#f5d18c" d="M152 155H171V162H169V164H151V157H152Z" />
    <path fill="#ac7a4d" d="M154 158H166V159H154ZM154 161H161V162H154Z" />
  </g>;
  if (state === 'READING') return <g>
    <path fill="#75513f" d="M153 163H163V165H174V174H151V171H153Z" />
    <path fill="#edcea1" d="M154 162H162V164H172V172H163V170H154Z" />
    <path fill="#a37755" d="M162 165H164V170H162Z" />
  </g>;
  if (state === 'CODING') return <g className="workshop-tap">
    <path fill="#dfb17a" d="M154 145H167V153H164V156H157V166H153V153H154Z" />
    <path fill="#6e645f" d="M153 144H166V149H153Z" />
    <path fill="#f7d995" d="M153 168H156V171H153ZM163 166H166V169H163Z" />
  </g>;
  if (state === 'ERROR_ALERT') return <g className="workshop-flicker" fill="#ed977f">
    <path d="M137 125H147V129H137ZM142 116H149V119H142ZM148 110H154V113H148ZM103 163H108V166H103Z" />
  </g>;
  if (state === 'CELEBRATE') return <g className="workshop-flicker" fill="#ffe1a0">
    <path d="M155 120H158V124H162V127H158V131H155V127H151V124H155ZM168 135H172V139H168ZM131 117H135V121H131Z" />
  </g>;
  if (state === 'VERDICT_SPEAKING') return <g className="workshop-flicker" fill="var(--ws-lamp)">
    <path d="M97 128H115V130H97ZM100 123H112V125H100ZM103 118H109V120H103Z" />
  </g>;
  return null;
}

export function Workshop({ state, resting, status }: NonNullable<ReturnType<typeof useWorkshopStage>> & { status: WorkshopStatus }) {
  const scene = resting ? 'IDLE' : state;
  const label = resting ? '工作记录已收起' : STATE_LABELS[state];
  const approval = scene === 'WAITING_APPROVAL' ? status.pixel?.approval : undefined;
  const helpers = !resting ? status.pixel?.active_subagents.length ?? 0 : 0;
  return <section className="workshop-stage" aria-label="画架工作场景" data-workshop-state={scene}>
    <svg className="workshop-scene" aria-hidden="true" viewBox="0 0 256 300" preserveAspectRatio="xMidYMid slice" shapeRendering="crispEdges">
      <WorkshopRoom />
      <Workbench state={scene} />
      <Attendants state={scene} />
      <WorkshopAction state={scene} />
    </svg>
    <div className="workshop-panel">
      <div className="workshop-heading"><span>古代机械的工作台</span>{status.project ? <small>{status.project}</small> : null}</div>
      <div className="workshop-cue" role="status"><strong>{label}</strong></div>
      {approval ? <button className="workshop-approval" type="button" onClick={status.approval}>
        {approval.tool_name} · 查看授权笺
      </button> : helpers > 0 ? <span className="workshop-note">{helpers} 位子代理正在工作</span> : null}
    </div>
  </section>;
}
