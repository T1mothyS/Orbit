import { createContext, useContext, useLayoutEffect, type ComponentProps } from 'react';
import { useLocation } from 'react-router-dom';
import { SettingRow as Row, Section } from '../../ui';
import { settingDefinition } from '../../utils/settings-registry';
import { settingId } from '../../utils/settings-search';
import { SettingsHeadingHelp } from '../../layouts/SettingsFrame';
import { useSettingsActive } from './SettingsState';

const SectionId = createContext('');

/** Semantic setting IDs are a feature concern; visuals belong exclusively to src/ui. */
export function SettingSection({ id, description, help, bare = false, ...props }: ComponentProps<typeof Section> & { id: string }) {
  const category = useLocation().pathname.split('/')[2];
  const setHeadingHelp = useContext(SettingsHeadingHelp), hideTitle = id === category;
  const active = useSettingsActive();
  useLayoutEffect(() => {
    if (!active || !hideTitle) return;
    setHeadingHelp(<>{description && <p>{description}</p>}{help && <div>{help}</div>}</>);
    return () => setHeadingHelp(undefined);
  }, [active, hideTitle, description, help, setHeadingHelp]);
  return <SectionId.Provider value={id}>
    <Section
      layout="grouped"
      bare={bare}
      hideTitle={hideTitle}
      {...props}
      description={hideTitle ? undefined : description}
      help={hideTitle ? undefined : help}
      id={`settings-${id}`}
    />
  </SectionId.Provider>;
}

/** A visual grouped card inside a bare SettingSection, sharing the outer section's search namespace. */
export function SettingsGroup(props: Omit<ComponentProps<typeof Section>, 'layout' | 'bare'>) {
  return <Section {...props} layout="grouped" />;
}

export function SettingRow({ id, description, help, keywords: _keywords, searchDescription: _search, ...props }: ComponentProps<typeof Row> & { keywords?: string[]; searchDescription?: string }) {
  const section = useContext(SectionId);
  return <Row {...props} description={description} help={help} id={id || settingDefinition(section, props.label)?.id || settingId(section, props.label)} />;
}
