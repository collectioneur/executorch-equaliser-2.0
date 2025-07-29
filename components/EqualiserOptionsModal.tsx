import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetView,
} from "@gorhom/bottom-sheet";
import Slider from "@react-native-community/slider";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { BubbleData, bubbleData } from "../assets/bindGroupLayouts";

interface EqualiserOptionsModalProps {
  isVisible: boolean;
  onClose: () => void;
  equaliserData: React.RefObject<BubbleData>;
}

const EqualiserOptionsModal: React.FC<EqualiserOptionsModalProps> = ({
  isVisible,
  onClose,
  equaliserData,
}) => {
  const modalRef = useRef<BottomSheetModal>(null);
  const [equaliserDataState, setEqualiserDataState] =
    React.useState<BubbleData | null>(bubbleData);

  const handleSheetChanges = useCallback((index: number) => {}, []);

  const handleDataChange = (key: keyof BubbleData, value: any) => {
    if (equaliserDataState) {
      setEqualiserDataState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          [key]: value,
        };
      });
      equaliserData.current = {
        ...equaliserData.current,
        [key]: value,
      };
    }
  };

  useEffect(() => {
    if (isVisible) {
      modalRef.current?.present();
    } else {
      onClose();
      modalRef.current?.dismiss();
    }
  }, [isVisible]);

  const snapPoints = useMemo(() => ["50%"], []);

  return (
    <BottomSheetModal
      ref={modalRef}
      onChange={handleSheetChanges}
      index={0}
      enableDynamicSizing={false}
      onDismiss={() => {
        onClose();
      }}
      snapPoints={snapPoints}
      enableDismissOnClose
      backdropComponent={(props) => (
        <BottomSheetBackdrop
          {...props}
          appearsOnIndex={0}
          disappearsOnIndex={-1}
          pressBehavior="close"
        />
      )}
    >
      <BottomSheetView style={{ padding: 16, alignItems: "center" }}>
        <Slider
          style={{ width: 300, height: 40 }}
          minimumValue={0.0}
          maximumValue={1.0}
          minimumTrackTintColor="#000000"
          maximumTrackTintColor="#FFFFFF"
          value={equaliserDataState?.scale}
          onValueChange={(value) => handleDataChange("scale", value)}
        />
      </BottomSheetView>
    </BottomSheetModal>
  );
};

export default EqualiserOptionsModal;
