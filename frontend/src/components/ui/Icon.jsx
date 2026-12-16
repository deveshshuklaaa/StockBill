import {
  AlertTriangle, ArrowLeft, BarChart3, Box, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight,
  Download, Eye, EyeOff, FileText, Filter, Home, IndianRupee, Info, LogOut, Menu, Pencil, Plus, Printer,
  Receipt, RefreshCw, Save, Search, Settings, Trash2, Truck, Upload, Users, Warehouse, X,
} from 'lucide-react'

const ICONS = {
  plus: Plus,
  edit: Pencil,
  trash: Trash2,
  search: Search,
  download: Download,
  upload: Upload,
  print: Printer,
  eye: Eye,
  'eye-off': EyeOff,
  x: X,
  check: Check,
  alert: AlertTriangle,
  info: Info,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-down': ChevronDown,
  menu: Menu,
  filter: Filter,
  refresh: RefreshCw,
  save: Save,
  file: FileText,
  box: Box,
  users: Users,
  truck: Truck,
  warehouse: Warehouse,
  receipt: Receipt,
  chart: BarChart3,
  settings: Settings,
  logout: LogOut,
  home: Home,
  'arrow-left': ArrowLeft,
  calendar: Calendar,
  rupee: IndianRupee,
}

export const ICON_NAMES = Object.keys(ICONS)

export default function Icon({ name, size = 16, className = '', strokeWidth = 2, label }) {
  const Component = ICONS[name]
  if (!Component) {
    if (import.meta.env?.DEV) console.warn(`Icon: unknown name "${name}"`)
    return null
  }
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true', focusable: 'false' }
  return <Component size={size} strokeWidth={strokeWidth} className={`ui-icon ${className}`.trim()} {...a11y} />
}
