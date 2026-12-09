import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 60 / 57;
  return (
    <Svg
      accessibilityLabel="Master App"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 60 57"
    >
      <ThemedPath
        d="M0 57V0H14.5L30 23.5L45.5 0H60V57H46.5V22L30 46L13.5 22V57H0Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
