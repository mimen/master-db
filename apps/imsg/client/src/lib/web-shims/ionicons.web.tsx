import { Text, type StyleProp, type TextProps, type TextStyle } from "react-native";

import { IONICONS_GLYPH_MAP } from "./ionicons-glyphs.web";

const IONICONS_FONT = require("../../../assets/fonts/Ionicons.web.ttf") as number;

export interface IoniconsProps extends TextProps {
  readonly name: string;
  readonly size?: number;
  readonly color?: string;
  readonly style?: StyleProp<TextStyle>;
}

function IoniconsComponent({ name, size = 12, color, style, ...rest }: IoniconsProps) {
  const codePoint = IONICONS_GLYPH_MAP[name];
  const glyph = codePoint !== undefined ? String.fromCodePoint(codePoint) : "?";
  return (
    <Text
      selectable={false}
      allowFontScaling={false}
      style={[
        {
          fontFamily: "ionicons",
          fontSize: size,
          color,
          fontStyle: "normal",
          fontWeight: "normal",
        },
        style,
      ]}
      {...rest}
    >
      {glyph}
    </Text>
  );
}

const Ionicons = Object.assign(IoniconsComponent, {
  font: { ionicons: IONICONS_FONT },
  glyphMap: IONICONS_GLYPH_MAP,
});

export default Ionicons;
