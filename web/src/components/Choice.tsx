import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

type Props = { value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; placeholder?: string; required?: boolean };

export function Choice({ value, onChange, options, placeholder, required }: Props) {
  return (
    <Select value={value} onValueChange={onChange} required={required}>
      <SelectTrigger className="w-full rounded-lg bg-white data-[size=default]:h-[44px]">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
